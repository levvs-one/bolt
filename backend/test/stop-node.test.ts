import type { AxiosService } from '../src/common/axios';
import type { NodesRepository } from '../src/modules/nodes/repositories/nodes.repository';
import type { Job } from 'bullmq';

import { Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { DeleteNodeByUuidCommand } from '../src/modules/nodes/commands/delete-node-by-uuid';
import { DeleteNodeByUuidHandler } from '../src/modules/nodes/commands/delete-node-by-uuid/delete-node-by-uuid.handler';
import { UpdateNodeCommand } from '../src/modules/nodes/commands/update-node';
import { StopNodeProcessor } from '../src/queue/_nodes/processors/stop-node.processor';

function createProcessor(scenario: string, deletion = false) {
    const node = { uuid: 'node-uuid', address: 'node.example', port: 3000, proxyUrl: null };
    const stop = mock.fn(async () => {
        if (scenario === 'stop throws') throw new Error('stop failed');
        return scenario === 'stop fails' ? fail(ERRORS.INTERNAL_SERVER_ERROR) : ok({});
    });
    const remove = mock.fn(async () => {
        if (scenario === 'delete fails') throw new Error('delete failed');
        if (scenario === 'delete disappeared')
            throw new PrismaClientKnownRequestError('Record missing', {
                code: 'P2025',
                clientVersion: Prisma.prismaVersion.client,
            });
        return true;
    });
    const deleteHandler = new DeleteNodeByUuidHandler({
        deleteByUUID: remove,
    } as unknown as NodesRepository);
    const update = mock.fn(async () => {
        if (scenario === 'update throws') throw new Error('update failed');
        return scenario === 'update fails' ? fail(ERRORS.UPDATE_NODE_ERROR) : ok(node);
    });
    const processor = new StopNodeProcessor(
        { stopXray: stop } as unknown as AxiosService,
        {
            execute: async () => {
                if (scenario === 'query throws') throw new Error('query failed');
                if (scenario === 'query fails') return fail(ERRORS.INTERNAL_SERVER_ERROR);
                if (scenario === 'missing node') return fail(ERRORS.NODE_NOT_FOUND);
                return ok(node);
            },
        } as unknown as QueryBus,
        {
            execute: async (command: unknown) => {
                if (command instanceof DeleteNodeByUuidCommand)
                    return deleteHandler.execute(command);
                assert.ok(command instanceof UpdateNodeCommand);
                assert.equal(command.node.isDisabled, true);
                return update();
            },
        } as unknown as CommandBus,
    );
    const job = { data: { nodeUuid: node.uuid, isNeedToBeDeleted: deletion } } as Job<{
        nodeUuid: string;
        isNeedToBeDeleted: boolean;
    }>;
    return { processor, job, stop, update, remove };
}

for (const scenario of [
    'query throws',
    'query fails',
    'stop throws',
    'stop fails',
    'update throws',
    'update fails',
    'delete fails',
]) {
    test(`node shutdown rejects the job when ${scenario}`, async (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        const fixture = createProcessor(scenario, scenario.startsWith('delete'));
        await assert.rejects(() => fixture.processor.process(fixture.job));
        if (scenario.startsWith('query') || scenario.startsWith('stop')) {
            assert.equal(fixture.update.mock.callCount(), 0);
            assert.equal(fixture.remove.mock.callCount(), 0);
        }
    });
}

test('successful shutdown stops Xray and saves the stopped state', async () => {
    const fixture = createProcessor('success');
    assert.equal(await fixture.processor.process(fixture.job), true);
    assert.equal(fixture.stop.mock.callCount(), 1);
    assert.equal(fixture.update.mock.callCount(), 1);
    assert.equal(fixture.remove.mock.callCount(), 0);
});

for (const scenario of ['success', 'delete disappeared']) {
    test(`node deletion preserves its existing behavior: ${scenario}`, async (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        const fixture = createProcessor(scenario, true);
        assert.equal(await fixture.processor.process(fixture.job), true);
        assert.equal(fixture.remove.mock.callCount(), 1);
        assert.equal(fixture.stop.mock.callCount(), 0);
        assert.equal(fixture.update.mock.callCount(), 0);
    });
}

test('shutdown of an already missing node stays a harmless no-op', async (context) => {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const fixture = createProcessor('missing node');
    assert.equal(await fixture.processor.process(fixture.job), false);
    assert.equal(fixture.stop.mock.callCount(), 0);
    assert.equal(fixture.update.mock.callCount(), 0);
    assert.equal(fixture.remove.mock.callCount(), 0);
});
