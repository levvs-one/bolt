import type { NodesSystemCacheService } from '../src/modules/nodes/nodes-system-cache.service';
import type { NodesRepository } from '../src/modules/nodes/repositories/nodes.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS, NODES_BULK_ACTIONS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { NodesEntity } from '../src/modules/nodes/entities';
import { NodesService } from '../src/modules/nodes/nodes.service';

const NODE_UUIDS = [
    '921f85e4-89ea-4623-94a1-bd510fb8ba26',
    '303b51c2-1d82-4d29-8862-9d3be97edaf0',
    'd1557cd2-617f-43cf-9ba0-aaf457b514ea',
];

function createService(failedIndex: number | null) {
    const node = new NodesEntity({
        id: 1n,
        name: 'Bulk action node',
        address: 'node.example',
        isDisabled: false,
        activeConfigProfileUuid: null,
        consumptionMultiplier: 1_000_000_000n,
        nodeConsumptionMultiplier: 1_000_000_000n,
    });
    const findByUUID = mock.fn(async (uuid: string) => {
        if (failedIndex !== null && NODE_UUIDS[failedIndex] === uuid) return null;
        node.uuid = uuid;
        return node;
    });
    const service = new NodesService(
        { findByUUID, update: async () => node } as unknown as NodesRepository,
        { emit: () => true } as unknown as EventEmitter2,
        {
            startNode: async () => undefined,
            stopNode: async () => undefined,
        } as unknown as NodesQueuesService,
        {} as QueryBus,
        {} as CommandBus,
        {
            delete: async () => undefined,
            getOne: async () => ({ system: null, onlineUsers: 0, versions: null, xrayUptime: 0 }),
        } as unknown as NodesSystemCacheService,
    );
    return { service, findByUUID };
}

for (const action of Object.values(NODES_BULK_ACTIONS)) {
    for (const failedIndex of [0, 1, null]) {
        test(`bulk node ${action} ${failedIndex === null ? 'succeeds for all nodes' : `reports failure at node ${failedIndex + 1}`}`, async () => {
            const fixture = createService(failedIndex);

            const result = await fixture.service.bulkNodesActions({ uuids: NODE_UUIDS, action });

            assert.deepEqual(result, failedIndex === null ? ok(true) : fail(ERRORS.NODE_NOT_FOUND));
            assert.equal(
                fixture.findByUUID.mock.callCount(),
                failedIndex === null ? NODE_UUIDS.length : failedIndex + 1,
            );
        });
    }
}
