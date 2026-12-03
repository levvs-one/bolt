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

function createProcessor(activeNodes: boolean[]) {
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
    }));
    const executeQuery = mock.fn(async (query: unknown) => {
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
        Object.assign(node, command.node);
        return ok(node);
    });
    const startXray = mock.fn(async (_payload: unknown, _target: { address: string }) =>
        ok({
            isStarted: true,
            system: { info: {}, stats: {} },
            nodeInformation: { version: '3.4.0' },
            version: '26.1.0',
        }),
    );
    const stopNode = mock.fn(async (_payload: unknown) => undefined);
    const processor = new StartAllNodesByProfileQueueProcessor(
        {
            getNodeHealth: async () => ok({ nodeVersion: '3.4.0' }),
            syncNodePlugins: async () => ok(undefined),
            startXray,
        } as unknown as AxiosService,
        {
            queues: {
                startNode: { pause: async () => undefined, resume: async () => undefined },
                startAllNodes: { pause: async () => undefined, resume: async () => undefined },
            },
            stopNode,
        } as unknown as NodesQueuesService,
        { execute: executeQuery } as unknown as QueryBus,
        { execute: executeCommand } as unknown as CommandBus,
        {
            delMany: async () => undefined,
            setMany: async () => undefined,
        } as unknown as RawCacheService,
        {
            get: async () => ({ meteredNodes: [], nodeDns: {} }),
        } as unknown as SumiSettingsService,
    );
    const job = {
        name: NODES_JOB_NAMES.START_ALL_BY_PROFILE,
        data: { profileUuid: 'profile-uuid', emitter: 'test' },
    } as Job;
    return { processor, nodes, startXray, stopNode, job };
}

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
