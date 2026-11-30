import type { AxiosService } from '../src/common/axios/axios.service';
import type { UsersQueuesService } from '../src/queue/_users/users-queues.service';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { QueryBus } from '@nestjs/cqrs';

import { EVENTS } from '../libs/contract/constants/events/events';
import { GetPluginByUuidQuery } from '../src/modules/node-plugins/queries/get-plugin-by-uuid';
import { GetNodeByUuidQuery } from '../src/modules/nodes/queries/get-node-by-uuid';
import { NODES_JOB_NAMES } from '../src/queue/_nodes/constants';
import { NodePluginsProcessor } from '../src/queue/_nodes/processors/node-plugins.processor';

function createProcessor(failure: string | null, throws = false, hasPlugin = true) {
    const error = new Error(`${failure} failed`);
    const connectionOpts = { address: 'node.example', port: 3000, proxyUrl: null };
    const reports = [{ actionReport: { userId: 1 } }, { actionReport: { userId: 2 } }];
    const result = (operation: string, response: unknown) => {
        if (operation !== failure) return { isOk: true, response };
        if (throws) throw error;
        return { isOk: false, message: error.message };
    };
    const execute = mock.fn(async (query: unknown) => {
        if (query instanceof GetNodeByUuidQuery) {
            return result('node', {
                ...connectionOpts,
                activePluginUuid: hasPlugin ? 'plugin-uuid' : null,
            });
        }
        if (query instanceof GetPluginByUuidQuery) {
            return result('plugin', { uuid: 'plugin-uuid', name: 'Plugin', pluginConfig: {} });
        }
        throw new Error('Unexpected query');
    });
    const syncNodePlugins = mock.fn(async () => result('sync', undefined));
    const collectTorrentBlockerReports = mock.fn(async () => result('reports', { reports }));
    const fireTorrentBlockerEvent = mock.fn(async () => {
        if (failure === 'enqueue') throw error;
    });
    const processor = new NodePluginsProcessor(
        { syncNodePlugins, collectTorrentBlockerReports } as unknown as AxiosService,
        { execute } as unknown as QueryBus,
        { fireTorrentBlockerEvent } as unknown as UsersQueuesService,
    );
    const job = (name: string) =>
        ({ name, data: { nodeUuid: 'node-uuid', connectionOpts } }) as Job;

    return {
        processor,
        job,
        reports,
        connectionOpts,
        syncNodePlugins,
        collectTorrentBlockerReports,
        fireTorrentBlockerEvent,
    };
}

for (const failure of ['node', 'plugin', 'sync']) {
    for (const throws of [false, true]) {
        test(`fails plugin sync when ${failure} ${throws ? 'throws' : 'returns an error'}`, async () => {
            const fixture = createProcessor(failure, throws);

            await assert.rejects(
                fixture.processor.process(fixture.job(NODES_JOB_NAMES.SYNC_NODE_PLUGINS)),
                new RegExp(`${failure} failed`),
            );
            assert.equal(fixture.syncNodePlugins.mock.callCount(), failure === 'sync' ? 1 : 0);
        });
    }
}

for (const throws of [false, true]) {
    test(`fails plugin removal when sync ${throws ? 'throws' : 'returns an error'}`, async () => {
        const fixture = createProcessor('sync', throws, false);

        await assert.rejects(
            fixture.processor.process(fixture.job(NODES_JOB_NAMES.SYNC_NODE_PLUGINS)),
            /sync failed/,
        );
    });

    test(`fails report collection when the node ${throws ? 'throws' : 'returns an error'}`, async () => {
        const fixture = createProcessor('reports', throws);

        await assert.rejects(
            fixture.processor.process(fixture.job(NODES_JOB_NAMES.COLLECT_REPORTS)),
            /reports failed/,
        );
        assert.equal(fixture.fireTorrentBlockerEvent.mock.callCount(), 0);
    });
}

test('fails report collection when forwarding a report throws', async () => {
    const fixture = createProcessor('enqueue', true);

    await assert.rejects(
        fixture.processor.process(fixture.job(NODES_JOB_NAMES.COLLECT_REPORTS)),
        /enqueue failed/,
    );
    assert.equal(fixture.collectTorrentBlockerReports.mock.callCount(), 1);
    assert.equal(fixture.fireTorrentBlockerEvent.mock.callCount(), 1);
});

for (const hasPlugin of [false, true]) {
    test(`completes plugin sync ${hasPlugin ? 'with' : 'without'} an active plugin`, async () => {
        const fixture = createProcessor(null, false, hasPlugin);

        await fixture.processor.process(fixture.job(NODES_JOB_NAMES.SYNC_NODE_PLUGINS));

        assert.equal(fixture.syncNodePlugins.mock.callCount(), 1);
        assert.deepEqual(fixture.syncNodePlugins.mock.calls[0].arguments, [
            {
                plugin: hasPlugin ? { uuid: 'plugin-uuid', name: 'Plugin', config: {} } : null,
            },
            fixture.connectionOpts,
        ]);
    });
}

test('forwards every collected report and returns the successful result', async () => {
    const fixture = createProcessor(null);

    const result = await fixture.processor.process(fixture.job(NODES_JOB_NAMES.COLLECT_REPORTS));

    assert.deepEqual(result, {
        success: true,
        nodeUuid: 'node-uuid',
        collectedReports: { reports: fixture.reports },
    });
    assert.deepEqual(
        fixture.fireTorrentBlockerEvent.mock.calls.map((call) => call.arguments),
        fixture.reports.map((report) => [
            {
                id: report.actionReport.userId,
                event: EVENTS.TORRENT_BLOCKER.REPORT,
                nodeUuid: 'node-uuid',
                report,
            },
        ]),
    );
});
