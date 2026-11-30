import type { AxiosService } from '../src/common/axios/axios.service';
import type { RawCacheService } from '../src/common/raw-cache';
import type { NodesQueuesService } from '../src/queue/_nodes/nodes-queues.service';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { GetResolvedIntegrationsQuery } from '../src/modules/node-integrations/queries/get-resolved-integrations';
import { GetPluginByUuidQuery } from '../src/modules/node-plugins/queries/get-plugin-by-uuid';
import { UpdateNodeCommand } from '../src/modules/nodes/commands/update-node';
import { GetNodeByUuidQuery } from '../src/modules/nodes/queries/get-node-by-uuid';
import { GetPreparedConfigWithUsersQuery } from '../src/modules/users/queries/get-prepared-config-with-users';
import { StartNodeProcessor } from '../src/queue/_nodes/processors/start-node.processor';

function createProcessor(failure: string | null) {
    const state = {
        uuid: 'node-uuid',
        id: 1n,
        name: 'Node',
        isConnecting: false,
        isConnected: false,
        activeInbounds: ['inbound-uuid'],
        activeConfigProfileUuid: 'profile-uuid',
        activePluginUuid: 'plugin-uuid',
        integrationUuids: [],
        address: 'node.example',
        port: 3000,
        proxyUrl: null,
        tags: [],
        countryCode: 'XX',
        lastStatusMessage: null as string | null,
    };
    const scenario = { failure };
    const executeQuery = mock.fn(async (query: unknown) => {
        if (query instanceof GetNodeByUuidQuery) return { isOk: true, response: { ...state } };
        if (query instanceof GetPluginByUuidQuery) {
            if (scenario.failure === 'plugin') return { isOk: false, message: 'Plugin missing' };
            return {
                isOk: true,
                response: { uuid: 'plugin-uuid', name: 'Plugin', pluginConfig: {} },
            };
        }
        if (query instanceof GetPreparedConfigWithUsersQuery) {
            if (scenario.failure === 'config') return { isOk: false };
            return { isOk: true, response: { config: {}, hashesPayload: {} } };
        }
        if (query instanceof GetResolvedIntegrationsQuery) {
            if (scenario.failure === 'integrations') return { isOk: false };
            return { isOk: true, response: new Map() };
        }
        throw new Error('Unexpected query');
    });
    const executeCommand = mock.fn(async (command: UpdateNodeCommand) => {
        if (scenario.failure === 'save' && command.node.isConnecting === false) {
            scenario.failure = null;
            return { isOk: false };
        }
        Object.assign(state, command.node);
        return { isOk: true, response: { ...state } };
    });
    const startXray = mock.fn(async () => ({
        isOk: true,
        response: {
            isStarted: true,
            system: { info: {}, stats: {} },
            nodeInformation: { version: '3.4.0' },
            version: '26.1.0',
        },
    }));
    const processor = new StartNodeProcessor(
        {
            getNodeHealth: async () => {
                if (scenario.failure === 'health') throw new Error('Health request failed');
                return { isOk: true, response: { nodeVersion: '3.4.0' } };
            },
            syncNodePlugins: async () => ({ isOk: true }),
            startXray,
        } as unknown as AxiosService,
        {} as NodesQueuesService,
        { execute: executeQuery } as unknown as QueryBus,
        new EventEmitter2(),
        { execute: executeCommand } as unknown as CommandBus,
        {
            delMany: async () => undefined,
            setMany: async () => undefined,
        } as unknown as RawCacheService,
    );
    const job = { data: { nodeUuid: state.uuid, force: true } } as Job<{
        nodeUuid: string;
        force?: boolean;
    }>;
    return { processor, state, scenario, job, executeCommand, startXray };
}

for (const failure of ['plugin', 'config', 'integrations', 'health', 'save']) {
    test(`releases the connecting state after a ${failure} failure and allows another start`, async () => {
        const fixture = createProcessor(failure);

        const error = await fixture.processor.process(fixture.job).catch((error: unknown) => error);
        assert.equal(fixture.state.isConnecting, false);
        assert.equal(fixture.state.isConnected, false);
        assert.ok(fixture.state.lastStatusMessage);
        assert.ok(error instanceof Error);

        fixture.scenario.failure = null;
        await fixture.processor.process(fixture.job);
        assert.equal(fixture.state.isConnecting, false);
        assert.equal(fixture.state.isConnected, true);
        assert.equal(fixture.state.lastStatusMessage, null);
    });
}

test('does not reset the state of a node already being started', async () => {
    const fixture = createProcessor(null);
    fixture.state.isConnecting = true;

    await fixture.processor.process(fixture.job);
    assert.equal(fixture.state.isConnecting, true);
    assert.equal(fixture.executeCommand.mock.callCount(), 0);
    assert.equal(fixture.startXray.mock.callCount(), 0);
});

test('completes a successful start without an extra state reset', async () => {
    const fixture = createProcessor(null);

    await fixture.processor.process(fixture.job);
    assert.equal(fixture.state.isConnecting, false);
    assert.equal(fixture.state.isConnected, true);
    assert.equal(fixture.executeCommand.mock.callCount(), 2);
    assert.equal(fixture.startXray.mock.callCount(), 1);
});
