import type { NodePluginRepository } from '../src/modules/node-plugins/repositories/node-plugins.repository';
import type { SharedListsRepository } from '../src/modules/node-plugins/repositories/shared-lists.repository';
import type { TorrentBlockerReportsRepository } from '../src/modules/node-plugins/repositories/torrent-blocker-report.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { QueryBus } from '@nestjs/cqrs';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { NodePluginService } from '../src/modules/node-plugins/node-plugins.service';
import { SharedListsService } from '../src/modules/node-plugins/shared-lists.service';

const QUERY_FAILURE = {
    isOk: false as const,
    code: 'QUERY_FAILED',
    message: 'database unavailable',
};

function createServices(failQueryAt: number | null, throws = false, nodes = ['node-1', 'node-2']) {
    let queryIndex = 0;
    const execute = mock.fn(async () => {
        if (queryIndex++ !== failQueryAt) return ok(nodes);
        if (throws) throw new Error(QUERY_FAILURE.message);
        return QUERY_FAILURE;
    });
    const deleteByUUID = mock.fn(async () => undefined);
    const syncNodePluginsBulk = mock.fn(async () => undefined);
    const pluginRepository = {
        findByUUID: async () => ({ uuid: 'plugin-1' }),
        getUuidsBySharedListName: async () => ['plugin-1', 'plugin-2'],
        deleteByUUID,
    } as unknown as NodePluginRepository;
    const queues = { syncNodePluginsBulk } as unknown as NodesQueuesService;
    const queryBus = { execute } as unknown as QueryBus;
    const pluginService = new NodePluginService(
        pluginRepository,
        queues,
        {} as TorrentBlockerReportsRepository,
        queryBus,
    );
    const sharedListsService = new SharedListsService(
        { findByName: async () => ({ name: 'shared-list' }) } as unknown as SharedListsRepository,
        pluginRepository,
        queues,
        queryBus,
    );
    return { pluginService, sharedListsService, deleteByUUID, syncNodePluginsBulk };
}

for (const throws of [false, true]) {
    for (const action of ['delete', 'sync'] as const) {
        test(`plugin ${action} reports a failed node lookup when the query ${throws ? 'throws' : 'returns an error'}`, async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            const fixture = createServices(0, throws);
            const result =
                action === 'delete'
                    ? await fixture.pluginService.deleteConfig('plugin-1')
                    : await fixture.pluginService.syncNodePluginByUuid('plugin-1');

            assert.deepEqual(result, throws ? fail(ERRORS.INTERNAL_SERVER_ERROR) : QUERY_FAILURE);
            assert.equal(fixture.deleteByUUID.mock.callCount(), 0);
            assert.equal(fixture.syncNodePluginsBulk.mock.callCount(), 0);
        });
    }

    for (const queryIndex of [0, 1]) {
        test(`shared list sync reports query ${queryIndex + 1} ${throws ? 'throwing' : 'returning an error'} without queuing a partial sync`, async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            const fixture = createServices(queryIndex, throws);

            const result = await fixture.sharedListsService.syncSharedList('shared-list');

            assert.deepEqual(result, throws ? fail(ERRORS.INTERNAL_SERVER_ERROR) : QUERY_FAILURE);
            assert.equal(fixture.syncNodePluginsBulk.mock.callCount(), 0);
        });
    }
}

for (const nodes of [[], ['node-1', 'node-2']]) {
    test(`plugin deletion succeeds with ${nodes.length} affected nodes`, async () => {
        const fixture = createServices(null, false, nodes);

        assert.deepEqual(await fixture.pluginService.deleteConfig('plugin-1'), ok(true));
        assert.equal(fixture.deleteByUUID.mock.callCount(), 1);
        assert.equal(fixture.syncNodePluginsBulk.mock.callCount(), nodes.length ? 1 : 0);
        if (nodes.length) {
            assert.deepEqual(fixture.syncNodePluginsBulk.mock.calls[0].arguments, [
                nodes.map((nodeUuid) => ({ nodeUuid })),
            ]);
        }
    });

    test(`plugin synchronization succeeds with ${nodes.length} affected nodes`, async () => {
        const fixture = createServices(null, false, nodes);

        assert.deepEqual(await fixture.pluginService.syncNodePluginByUuid('plugin-1'), ok(true));
        assert.equal(fixture.syncNodePluginsBulk.mock.callCount(), nodes.length ? 1 : 0);
    });

    test(`shared list sync succeeds with ${nodes.length} distinct affected nodes`, async (context) => {
        context.mock.method(Logger.prototype, 'log', () => undefined);
        const fixture = createServices(null, false, nodes);

        assert.deepEqual(await fixture.sharedListsService.syncSharedList('shared-list'), ok(true));
        assert.equal(fixture.syncNodePluginsBulk.mock.callCount(), nodes.length ? 1 : 0);
        if (nodes.length) {
            assert.deepEqual(fixture.syncNodePluginsBulk.mock.calls[0].arguments, [
                nodes.map((nodeUuid) => ({ nodeUuid })),
            ]);
        }
    });
}
