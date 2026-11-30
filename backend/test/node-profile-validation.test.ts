import type { TResult } from '../src/common/types';
import type { NodesSystemCacheService } from '../src/modules/nodes/nodes-system-cache.service';
import type { NodesRepository } from '../src/modules/nodes/repositories/nodes.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import {
    ConfigProfileInboundEntity,
    ConfigProfileWithInboundsAndNodesEntity,
} from '../src/modules/config-profiles/entities';
import { NodesEntity } from '../src/modules/nodes/entities';
import { NodesService } from '../src/modules/nodes/nodes.service';

const NODE_UUID = '921f85e4-89ea-4623-94a1-bd510fb8ba26';
const PROFILE_UUID = '303b51c2-1d82-4d29-8862-9d3be97edaf0';
const INBOUND_UUID = 'd1557cd2-617f-43cf-9ba0-aaf457b514ea';
const configProfile = { activeConfigProfileUuid: PROFILE_UUID, activeInbounds: [INBOUND_UUID] };

function createService(profileResult: TResult<ConfigProfileWithInboundsAndNodesEntity> | Error) {
    const node = new NodesEntity({
        uuid: NODE_UUID,
        id: 1n,
        name: 'Profile validation',
        address: 'node.example',
        isDisabled: false,
        activeConfigProfileUuid: PROFILE_UUID,
        consumptionMultiplier: 1_000_000_000n,
        nodeConsumptionMultiplier: 1_000_000_000n,
        trafficUsedBytes: 0n,
        trafficLimitBytes: 0n,
    });
    const create = mock.fn(async () => node);
    const update = mock.fn(async () => node);
    const addInboundsToNode = mock.fn(async () => true);
    const removeInboundsFromNode = mock.fn(async () => true);
    const startNode = mock.fn(async () => undefined);
    const emit = mock.fn(() => true);
    const execute = mock.fn(async () => {
        if (profileResult instanceof Error) throw profileResult;
        return profileResult;
    });
    const service = new NodesService(
        {
            create,
            update,
            addInboundsToNode,
            removeInboundsFromNode,
            findByUUID: async () => node,
        } as unknown as NodesRepository,
        { emit } as unknown as EventEmitter2,
        { startNode } as unknown as NodesQueuesService,
        { execute } as unknown as QueryBus,
        {} as CommandBus,
        {
            getOne: async () => ({ system: null, onlineUsers: 0, versions: null, xrayUptime: 0 }),
        } as unknown as NodesSystemCacheService,
    );
    return {
        service,
        create,
        update,
        addInboundsToNode,
        removeInboundsFromNode,
        startNode,
        emit,
        execute,
    };
}

const validProfile = (inbounds: string[]) =>
    ok(
        new ConfigProfileWithInboundsAndNodesEntity({
            uuid: PROFILE_UUID,
            inbounds: inbounds.map((uuid) => new ConfigProfileInboundEntity({ uuid })),
        }),
    );

for (const action of ['create', 'update'] as const) {
    for (const [scenario, profileResult, expected] of [
        [
            'missing profile',
            fail(ERRORS.CONFIG_PROFILE_NOT_FOUND),
            fail(ERRORS.CONFIG_PROFILE_NOT_FOUND),
        ],
        [
            'failed lookup',
            fail(ERRORS.GET_CONFIG_PROFILE_BY_UUID_ERROR),
            fail(ERRORS.GET_CONFIG_PROFILE_BY_UUID_ERROR),
        ],
        [
            'foreign inbound',
            validProfile([]),
            fail(ERRORS.CONFIG_PROFILE_INBOUND_NOT_FOUND_IN_SPECIFIED_PROFILE),
        ],
        [
            'thrown lookup',
            new Error('database unavailable'),
            fail(action === 'create' ? ERRORS.CREATE_NODE_ERROR : ERRORS.UPDATE_NODE_ERROR),
        ],
    ] as const) {
        test(`node ${action} leaves storage untouched after ${scenario}`, async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            const fixture = createService(profileResult);
            const result =
                action === 'create'
                    ? await fixture.service.createNode({
                          name: 'Profile validation',
                          address: 'node.example',
                          countryCode: 'XX',
                          isTrafficTrackingActive: false,
                          configProfile,
                      })
                    : await fixture.service.updateNode({ uuid: NODE_UUID, configProfile });

            assert.deepEqual(result, expected);
            for (const operation of [
                fixture.create,
                fixture.update,
                fixture.addInboundsToNode,
                fixture.removeInboundsFromNode,
                fixture.startNode,
                fixture.emit,
            ]) {
                assert.equal(operation.mock.callCount(), 0, scenario);
            }
        });
    }

    test(`node ${action} accepts inbounds belonging to the selected profile`, async () => {
        const fixture = createService(validProfile([INBOUND_UUID]));
        const result =
            action === 'create'
                ? await fixture.service.createNode({
                      name: 'Profile validation',
                      address: 'node.example',
                      countryCode: 'XX',
                      isTrafficTrackingActive: false,
                      configProfile,
                  })
                : await fixture.service.updateNode({ uuid: NODE_UUID, configProfile });

        assert.equal(result.isOk, true);
        assert.equal(fixture.create.mock.callCount(), action === 'create' ? 1 : 0);
        assert.equal(fixture.update.mock.callCount(), action === 'update' ? 1 : 0);
        assert.equal(fixture.addInboundsToNode.mock.callCount(), 1);
        assert.equal(fixture.startNode.mock.callCount(), 1);
    });
}

test('node updates without a profile keep existing inbounds and skip profile validation', async () => {
    const fixture = createService(new Error('Unexpected profile lookup'));

    const result = await fixture.service.updateNode({ uuid: NODE_UUID, name: 'Renamed node' });

    assert.equal(result.isOk, true);
    assert.equal(fixture.execute.mock.callCount(), 0);
    assert.equal(fixture.update.mock.callCount(), 1);
    assert.equal(fixture.removeInboundsFromNode.mock.callCount(), 0);
    assert.equal(fixture.addInboundsToNode.mock.callCount(), 0);
    assert.equal(fixture.startNode.mock.callCount(), 0);
});
