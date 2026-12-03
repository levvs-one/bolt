import type { AxiosService } from '../src/common/axios';
import type { RawCacheService } from '../src/common/raw-cache';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { INodeHealthCheckPayload } from '../src/queue/_nodes/interfaces';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS, EVENTS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { UpdateNodeCommand } from '../src/modules/nodes/commands/update-node';
import { NodeHealthCheckQueueProcessor } from '../src/queue/_nodes/processors/node-health-check.processor';

function createProcessor(mode: string, failure?: string) {
    const node = { uuid: 'node-uuid', address: 'node.example', port: 3000 };
    const getStats = mock.fn(async () => {
        if (failure === 'request throws') throw new Error('request failed');
        return mode === 'disconnected'
            ? fail(ERRORS.INTERNAL_SERVER_ERROR)
            : ok({
                  xrayInfo: mode === 'missing Xray info' ? null : { uptime: 1 },
                  system: { stats: {} },
                  plugins: { torrentBlocker: { reportsCount: mode === 'reports' ? 1 : 0 } },
              });
    });
    const update = mock.fn(async (command: UpdateNodeCommand) => {
        if (failure === 'update throws') throw new Error('update failed');
        return failure === 'update fails'
            ? fail(ERRORS.UPDATE_NODE_ERROR)
            : ok({ ...node, ...command.node });
    });
    const start = mock.fn(async () => {
        if (failure === 'enqueue throws') throw new Error('enqueue failed');
    });
    const collect = mock.fn(async () => {
        if (failure === 'enqueue throws') throw new Error('enqueue failed');
    });
    const emitter = new EventEmitter2();
    const events: string[] = [];
    for (const event of [EVENTS.NODE.CONNECTION_LOST, EVENTS.NODE.CONNECTION_RESTORED]) {
        emitter.on(event, () => events.push(event));
    }
    const processor = new NodeHealthCheckQueueProcessor(
        { execute: update } as unknown as CommandBus,
        emitter,
        { getSystemStats: getStats } as unknown as AxiosService,
        { startNode: start, collectReports: collect } as unknown as NodesQueuesService,
        {
            setMany: async () => undefined,
            delMany: async () => undefined,
        } as unknown as RawCacheService,
    );
    const job = {
        data: {
            nodeUuid: node.uuid,
            isConnected: mode !== 'restored',
            connectionOpts: { address: node.address, port: node.port, proxyUrl: null },
        },
    } as Job<INodeHealthCheckPayload>;
    return { processor, job, update, start, collect, events, getStats };
}

for (const mode of ['missing Xray info', 'restored', 'disconnected']) {
    for (const failure of ['update fails', 'update throws']) {
        test(`health check fails the job when ${mode} ${failure}`, async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            context.mock.method(Logger.prototype, 'warn', () => undefined);
            const fixture = createProcessor(mode, failure);
            await assert.rejects(() => fixture.processor.process(fixture.job));
            assert.equal(fixture.start.mock.callCount(), 0);
            assert.deepEqual(fixture.events, []);
        });
    }
}

for (const mode of ['restored', 'disconnected', 'reports']) {
    test(`health check fails the job if ${mode} cannot enqueue required work`, async (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        context.mock.method(Logger.prototype, 'warn', () => undefined);
        const fixture = createProcessor(mode, 'enqueue throws');
        await assert.rejects(() => fixture.processor.process(fixture.job));
        assert.deepEqual(fixture.events, []);
    });
}

test('health check propagates an unexpected request exception', async (context) => {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const fixture = createProcessor('connected', 'request throws');
    await assert.rejects(() => fixture.processor.process(fixture.job), /request failed/);
    assert.equal(fixture.update.mock.callCount(), 0);
});

for (const mode of ['connected', 'missing Xray info', 'restored', 'disconnected', 'reports']) {
    test(`health check keeps the successful ${mode} behavior`, async (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        context.mock.method(Logger.prototype, 'warn', () => undefined);
        context.mock.method(Logger.prototype, 'log', () => undefined);
        const fixture = createProcessor(mode);
        await fixture.processor.process(fixture.job);
        assert.equal(fixture.getStats.mock.callCount(), mode === 'disconnected' ? 2 : 1);
        assert.equal(
            fixture.update.mock.callCount(),
            ['restored', 'disconnected', 'missing Xray info'].includes(mode) ? 1 : 0,
        );
        assert.equal(
            fixture.start.mock.callCount(),
            ['restored', 'disconnected'].includes(mode) ? 1 : 0,
        );
        assert.equal(fixture.collect.mock.callCount(), mode === 'reports' ? 1 : 0);
        assert.deepEqual(
            fixture.events,
            mode === 'restored'
                ? [EVENTS.NODE.CONNECTION_RESTORED]
                : mode === 'disconnected'
                  ? [EVENTS.NODE.CONNECTION_LOST]
                  : [],
        );
    });
}
