import type { TypedConfigService } from '../src/common/config/app-config';
import type { UsersRepository } from '../src/modules/users/repositories/users.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { UsersQueuesService } from '../src/queue/_users';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';

import { ERRORS, USERS_STATUS } from '../libs/contract/constants';
import { BulkDeleteByStatusCommand } from '../src/modules/users/commands/bulk-delete-by-status';
import { BulkDeleteByStatusHandler } from '../src/modules/users/commands/bulk-delete-by-status/bulk-delete-by-status.handler';
import { USERS_JOB_NAMES } from '../src/queue/_users/constants/users-job-name.constant';
import { SerialUsersOperationsQueueProcessor } from '../src/queue/_users/processors/serial-operations.processor';

const DELETED_BATCH_SIZE = 3;

function createProcessor(context: TestContext, failAt?: number, dispatchFailure = false) {
    context.mock.method(Logger.prototype, 'log', () => undefined);
    context.mock.method(Logger.prototype, 'debug', () => undefined);
    const errors = context.mock.method(Logger.prototype, 'error', () => undefined);
    const failure = new Error('Delete persistence unavailable');
    let batchNumber = 0;
    const remove = context.mock.fn(async () => {
        batchNumber++;
        if (failAt === batchNumber) throw failure;
        return batchNumber === 1 ? DELETED_BATCH_SIZE : 0;
    });
    const handler = new BulkDeleteByStatusHandler({
        deleteManyByStatus: remove,
    } as unknown as UsersRepository);
    const execute = context.mock.fn(async (command: BulkDeleteByStatusCommand) => {
        assert.ok(command instanceof BulkDeleteByStatusCommand);
        if (dispatchFailure && failAt === batchNumber + 1) {
            batchNumber++;
            throw failure;
        }
        return handler.execute(command);
    });
    const synchronize = context.mock.fn(async () => undefined);
    const processor = new SerialUsersOperationsQueueProcessor(
        {} as QueryBus,
        { startAllNodesWithoutDeduplication: synchronize } as unknown as NodesQueuesService,
        { execute } as unknown as CommandBus,
        {} as TypedConfigService,
        {} as UsersQueuesService,
    );
    return { processor, execute, synchronize, errors, failure };
}

for (const status of [USERS_STATUS.ACTIVE, USERS_STATUS.DISABLED]) {
    for (const failAt of [1, 2]) {
        for (const dispatchFailure of [false, true]) {
            test(`bulk delete ${status} fails at batch ${failAt} with dispatchFailure=${dispatchFailure}`, async (context) => {
                const fixture = createProcessor(context, failAt, dispatchFailure);
                const job = { name: USERS_JOB_NAMES.DELETE_BY_STATUS, data: { status } } as Job;
                await assert.rejects(fixture.processor.process(job), {
                    message: dispatchFailure
                        ? fixture.failure.message
                        : ERRORS.BULK_DELETE_BY_STATUS_ERROR.message,
                });
                assert.equal(fixture.execute.mock.callCount(), failAt);
                assert.equal(
                    fixture.synchronize.mock.callCount(),
                    status === USERS_STATUS.ACTIVE ? 1 : 0,
                );
                assert.ok(
                    fixture.errors.mock.calls.some((call) =>
                        String(call.arguments[0]).includes(
                            `after deleting ${failAt === 2 ? DELETED_BATCH_SIZE : 0} users`,
                        ),
                    ),
                );
            });
        }
    }

    test(`bulk delete ${status} returns the total after every batch succeeds`, async (context) => {
        const fixture = createProcessor(context);
        const result = await fixture.processor.process({
            name: USERS_JOB_NAMES.DELETE_BY_STATUS,
            data: { status },
        } as Job);
        assert.deepEqual(result, { isOk: true, response: { deletedCount: DELETED_BATCH_SIZE } });
        assert.equal(fixture.execute.mock.callCount(), 2);
        assert.equal(fixture.synchronize.mock.callCount(), status === USERS_STATUS.ACTIVE ? 1 : 0);
    });
}
