import type { UsersService } from '../src/modules/users/users.service';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus } from '@nestjs/cqrs';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok, type TResult } from '../src/common/types';
import { ResetUserTrafficCommand } from '../src/modules/users/commands/reset-user-traffic';
import { ResetUserTrafficHandler } from '../src/modules/users/commands/reset-user-traffic/reset-user-traffic.handler';
import { RevokeUserSubscriptionCommand } from '../src/modules/users/commands/revoke-user-subscription';
import { RevokeUserSubscriptionHandler } from '../src/modules/users/commands/revoke-user-subscription/revoke-user-subscription.handler';
import { UpdateUserWithServiceCommand } from '../src/modules/users/commands/update-user-with-service';
import { UpdateUserWithServiceHandler } from '../src/modules/users/commands/update-user-with-service/update-user-with-service.handler';
import { USERS_JOB_NAMES } from '../src/queue/_users/constants/users-job-name.constant';
import { UsersModifyManyQueueProcessor } from '../src/queue/_users/processors/modify-many-users.processor';

const TEST_USER_ID = 7;
const JOBS = [
    USERS_JOB_NAMES.RESET_MANY_USERS_TRAFFIC,
    USERS_JOB_NAMES.REVOKE_MANY_USERS_SUBSCRIPTION,
    USERS_JOB_NAMES.UPDATE_MANY_USERS,
];

function createProcessor(
    context: TestContext,
    result: Error | TResult<unknown>,
    busFailure = false,
) {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const operation = context.mock.fn(async () => {
        if (result instanceof Error) throw result;
        return result;
    });
    const service = {
        resetUserTraffic: operation,
        revokeUserSubscription: operation,
        updateUser: operation,
    } as unknown as UsersService;
    const reset = new ResetUserTrafficHandler(service);
    const revoke = new RevokeUserSubscriptionHandler(service);
    const update = new UpdateUserWithServiceHandler(service);
    const execute = context.mock.fn(async (command: unknown) => {
        if (busFailure) throw result;
        if (command instanceof ResetUserTrafficCommand) return reset.execute(command);
        if (command instanceof RevokeUserSubscriptionCommand) return revoke.execute(command);
        if (command instanceof UpdateUserWithServiceCommand) return update.execute(command);
        assert.fail('Unexpected bulk user command');
    });
    const processor = new UsersModifyManyQueueProcessor({ execute } as unknown as CommandBus);
    return { processor, operation, execute };
}

function job(name: string): Job {
    return {
        name,
        data: {
            userId: TEST_USER_ID,
            fields: { trafficLimitBytes: '2048', telegramId: null },
        },
    } as Job;
}

test('queued updates reject invalid expiration values before calling the user service', async (context) => {
    const fixture = createProcessor(context, ok({ id: TEST_USER_ID }));
    for (const expireAt of ['not-a-date', '2026-13-32T00:00:00Z', null, 0]) {
        const update = job(USERS_JOB_NAMES.UPDATE_MANY_USERS);
        update.data.fields.expireAt = expireAt;
        await assert.rejects(fixture.processor.process(update));
    }
    assert.equal(fixture.operation.mock.callCount(), 0);
    assert.equal(fixture.execute.mock.callCount(), 0);
});

for (const name of JOBS) {
    test(`${name} rejects a service failure instead of acknowledging the user job`, async (context) => {
        const failure = fail(ERRORS.USER_NOT_FOUND);
        const fixture = createProcessor(context, failure);
        await assert.rejects(fixture.processor.process(job(name)), { message: failure.message });
        assert.equal(fixture.operation.mock.callCount(), 1);
        assert.equal(fixture.execute.mock.callCount(), 1);
    });

    test(`${name} propagates service exceptions without repeating the operation`, async (context) => {
        const error = new Error('User storage unavailable');
        const fixture = createProcessor(context, error);
        await assert.rejects(fixture.processor.process(job(name)), (caught) => caught === error);
        assert.equal(fixture.operation.mock.callCount(), 1);
    });

    test(`${name} propagates command dispatch failures`, async (context) => {
        const error = new Error('Command dispatch failed');
        const fixture = createProcessor(context, error, true);
        await assert.rejects(fixture.processor.process(job(name)), (caught) => caught === error);
        assert.equal(fixture.operation.mock.callCount(), 0);
        assert.equal(fixture.execute.mock.callCount(), 1);
    });

    test(`${name} preserves successful handling and numeric queue payload conversion`, async (context) => {
        const fixture = createProcessor(context, ok({ id: TEST_USER_ID }));
        await assert.doesNotReject(fixture.processor.process(job(name)));
        assert.equal(fixture.operation.mock.callCount(), 1);
        assert.equal(fixture.execute.mock.callCount(), 1);
        const [command] = fixture.execute.mock.calls[0].arguments;
        if (command instanceof UpdateUserWithServiceCommand) {
            assert.equal(command.dto.id, TEST_USER_ID);
            assert.equal(command.dto.trafficLimitBytes, 2048);
            assert.equal(command.dto.telegramId, null);
        }
    });
}
