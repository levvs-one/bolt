import type { AxiosService } from '../src/common/axios';
import type { RawCacheService } from '../src/common/raw-cache';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';

import { ok } from '../src/common/types';
import { GetResolvedIntegrationsQuery } from '../src/modules/node-integrations/queries/get-resolved-integrations';
import { GetAllPluginsQuery } from '../src/modules/node-plugins/queries/get-all-plugins';
import { UpdateNodeCommand } from '../src/modules/nodes/commands/update-node';
import { FindNodesByCriteriaQuery } from '../src/modules/nodes/queries/find-nodes-by-criteria';
import { GetPreparedConfigWithUsersQuery } from '../src/modules/users/queries/get-prepared-config-with-users';
import { NODES_JOB_NAMES } from '../src/queue/_nodes/constants';
import { StartAllNodesByProfileQueueProcessor } from '../src/queue/_nodes/processors/start-all-nodes-by-profile.processor';

function createProcessor(activeNodes: boolean[], failure: string | null = null) {
    const scenario = { failure };
    const nodes = activeNodes.map((active, index) => ({
        uuid: `node-${index}`,
        id: BigInt(index + 1),
        name: `Node ${index}`,
        address: `node-${index}.example`,
        port: 3000,
        proxyUrl: null,
        tags: [],
        countryCode: 'XX',
        integrationUuids: [],
        activePluginUuid: null,
        activeConfigProfileUuid: 'profile-uuid',
        activeInbounds: active ? [{ tag: 'vless', protocol: 'vless' }] : [],
        isConnecting: false,
        isConnected: false,
        isDisabled: false,
        lastStatusMessage: null as string | null,
    }));
    const executeQuery = mock.fn(async (query: unknown) => {
        if (
            (query instanceof FindNodesByCriteriaQuery && scenario.failure === 'lookup') ||
            (query instanceof GetAllPluginsQuery && scenario.failure === 'plugins') ||
            (query instanceof GetResolvedIntegrationsQuery &&
                scenario.failure === 'integrations') ||
            (query instanceof GetPreparedConfigWithUsersQuery &&
                (scenario.failure === 'config' ||
                    (scenario.failure === 'own-config' && query.nodeUuid))) ||
            (query instanceof GetAllPluginsQuery && scenario.failure?.startsWith('cleanup-'))
        ) {
            return { isOk: false, message: 'Dependency unavailable' };
        }
        if (query instanceof FindNodesByCriteriaQuery) return ok(nodes);
        if (query instanceof GetAllPluginsQuery) return ok([]);
        if (query instanceof GetResolvedIntegrationsQuery) return ok(new Map());
        if (query instanceof GetPreparedConfigWithUsersQuery) {
            return ok({
                config: { inbounds: [{ tag: 'vless', protocol: 'vless' }] },
                hashesPayload: { emptyConfig: 'config-hash', inbounds: [{ tag: 'vless' }] },
            });
        }
        throw new Error('Unexpected query');
    });
    const executeCommand = mock.fn(async (command: UpdateNodeCommand) => {
        const node = nodes.find((node) => node.uuid === command.node.uuid);
        assert.ok(node);
        if (command.node.isConnecting === false && node === nodes[0]) {
            if (scenario.failure === 'cleanup-response') return { isOk: false };
            if (scenario.failure === 'cleanup-throw') throw new Error('Reset unavailable');
            if (scenario.failure === 'finish-save-throw') {
                scenario.failure = null;
                throw new Error('Save unavailable');
            }
        }
        if (
            (scenario.failure === 'connect-save' && command.node.isConnecting === true) ||
            (scenario.failure === 'finish-save' && command.node.isConnecting === false)
        ) {
            scenario.failure = null;
            return { isOk: false };
        }
        Object.assign(node, command.node);
        return ok(node);
    });
    const startXray = mock.fn(async (_payload: unknown, _target: { address: string }) => {
        if (scenario.failure === 'start') throw new Error('Start request failed');
        if (scenario.failure === 'start-result') return { isOk: false, message: 'Start refused' };
        return ok({
            isStarted: scenario.failure !== 'not-started',
            system: { info: {}, stats: {} },
            nodeInformation: { version: '3.4.0' },
            version: '26.1.0',
        });
    });
    const stopNode = mock.fn(async (_payload: unknown) => undefined);
    const queues = [0, 1].map(() => ({
        pause: mock.fn(async () => undefined),
        resume: mock.fn(async () => undefined),
    }));
    const axios = {
        getNodeHealth: async (_target: { address: string }) => {
            if (scenario.failure === 'health') throw new Error('Health request failed');
            if (scenario.failure === 'health-result') {
                return { isOk: false, message: 'Node unavailable' };
            }
            if (scenario.failure === 'unknown-version') return ok({ nodeVersion: null });
            return ok({ nodeVersion: '3.4.0' });
        },
        syncNodePlugins: async () => {
            if (scenario.failure === 'sync') throw new Error('Plugin sync failed');
            if (scenario.failure === 'sync-result') return { isOk: false, message: 'Sync refused' };
            return ok(undefined);
        },
        startXray,
    };
    const processor = new StartAllNodesByProfileQueueProcessor(
        axios as unknown as AxiosService,
        {
            queues: {
                startNode: queues[0],
                startAllNodes: queues[1],
            },
            stopNode,
        } as unknown as NodesQueuesService,
        { execute: executeQuery } as unknown as QueryBus,
        { execute: executeCommand } as unknown as CommandBus,
        {
            delMany: async () => {
                if (scenario.failure === 'cache-delete') throw new Error('Cache unavailable');
            },
            setMany: async () => {
                if (scenario.failure === 'cache-save') throw new Error('Cache unavailable');
            },
        } as unknown as RawCacheService,
        {
            get: async () => {
                if (scenario.failure === 'settings') throw new Error('Settings unavailable');
                return {
                    meteredNodes: scenario.failure === 'own-config' ? [nodes[0].uuid] : [],
                    nodeDns: {},
                };
            },
        } as unknown as SumiSettingsService,
    );
    const job = {
        name: NODES_JOB_NAMES.START_ALL_BY_PROFILE,
        data: { profileUuid: 'profile-uuid', emitter: 'test' },
    } as Job;
    return { processor, nodes, startXray, stopNode, job, scenario, queues, axios };
}

for (const failure of [
    'lookup',
    'plugins',
    'integrations',
    'config',
    'own-config',
    'connect-save',
    'finish-save',
    'finish-save-throw',
    'health',
    'health-result',
    'unknown-version',
    'sync',
    'sync-result',
    'start',
    'start-result',
    'not-started',
    'settings',
    'cache-delete',
    'cache-save',
    'missing-plugin',
]) {
    test(`bulk node start releases connection flags and fails the job after ${failure}`, async (context) => {
        context.mock.method(Logger.prototype, 'log', () => undefined);
        context.mock.method(Logger.prototype, 'error', () => undefined);
        const fixture = createProcessor([true, true], failure);
        if (failure === 'missing-plugin') {
            Object.assign(fixture.nodes[0], { activePluginUuid: 'missing' });
        }

        const error = await fixture.processor.process(fixture.job).catch((error: unknown) => error);
        assert.ok(error instanceof Error);
        for (const node of fixture.nodes) assert.equal(node.isConnecting, false);
        if (
            ['own-config', 'finish-save', 'finish-save-throw', 'missing-plugin'].includes(failure)
        ) {
            assert.equal(fixture.nodes[1].isConnected, true);
        }
        if (failure === 'health-result') {
            for (const node of fixture.nodes)
                assert.equal(node.lastStatusMessage, 'Node unavailable');
        }

        fixture.scenario.failure = null;
        Object.assign(fixture.nodes[0], { activePluginUuid: null });
        await fixture.processor.process(fixture.job);
        for (const node of fixture.nodes) {
            assert.equal(node.isConnecting, false);
            assert.equal(node.isConnected, true);
            assert.equal(node.lastStatusMessage, null);
        }
    });
}

for (const failure of ['cleanup-response', 'cleanup-throw']) {
    test(`bulk node start attempts every state reset and resumes queues after ${failure}`, async (context) => {
        context.mock.method(Logger.prototype, 'log', () => undefined);
        context.mock.method(Logger.prototype, 'error', () => undefined);
        const fixture = createProcessor([true, true], failure);

        await assert.rejects(
            () => fixture.processor.process(fixture.job),
            (error) => {
                assert.ok(error instanceof AggregateError);
                assert.equal(error.errors.length, 1);
                assert.ok(error.cause instanceof Error);
                assert.match(error.cause.message, /Failed to get all plugins/);
                return true;
            },
        );
        assert.equal(fixture.nodes[0].isConnecting, true);
        assert.equal(fixture.nodes[1].isConnecting, false);
        for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 1);

        fixture.scenario.failure = null;
        await fixture.processor.process(fixture.job);
        for (const node of fixture.nodes) assert.equal(node.isConnecting, false);
    });
}

test('bulk node start waits for active mappers before resetting flags and resuming queues', async (context) => {
    context.mock.method(Logger.prototype, 'log', () => undefined);
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const fixture = createProcessor([true, true]);
    const secondEntered = Promise.withResolvers<void>();
    const releaseSecond = Promise.withResolvers<void>();
    context.mock.method(fixture.axios, 'getNodeHealth', async (target: { address: string }) => {
        if (target.address === fixture.nodes[0].address) {
            await secondEntered.promise;
            throw new Error('First node failed');
        }
        secondEntered.resolve();
        await releaseSecond.promise;
        return ok({ nodeVersion: '3.4.0' });
    });
    const result = fixture.processor.process(fixture.job).catch((error: unknown) => error);
    try {
        await secondEntered.promise;
        await new Promise<void>((resolve) => setImmediate(resolve));
        for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 0);
        assert.equal(fixture.nodes[1].isConnecting, true);
    } finally {
        releaseSecond.resolve();
        assert.ok((await result) instanceof Error);
    }
    assert.equal(fixture.nodes[0].isConnecting, false);
    assert.equal(fixture.nodes[1].isConnecting, false);
    assert.equal(fixture.nodes[1].isConnected, true);
    for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 1);
});

for (const activeNodes of [
    [true, false],
    [false, true],
    [false, false],
    [true, true],
]) {
    test(`bulk node start excludes nodes without inbounds: ${activeNodes.join(',')}`, async (context) => {
        context.mock.method(Logger.prototype, 'log', () => undefined);
        context.mock.method(Logger.prototype, 'warn', () => undefined);
        const fixture = createProcessor(activeNodes);

        await fixture.processor.process(fixture.job);

        assert.equal(fixture.startXray.mock.callCount(), activeNodes.filter(Boolean).length);
        assert.equal(
            fixture.stopNode.mock.callCount(),
            activeNodes.filter((active) => !active).length,
        );
        for (const [index, node] of fixture.nodes.entries()) {
            assert.equal(node.isConnecting, false);
            assert.equal(node.isConnected, activeNodes[index]);
            assert.equal(node.isDisabled, !activeNodes[index]);
            assert.equal(
                fixture.startXray.mock.calls.some(
                    (call) => call.arguments[1].address === node.address,
                ),
                activeNodes[index],
            );
        }
    });
}
