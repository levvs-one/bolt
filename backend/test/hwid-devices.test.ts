import type { HwidUserDevicesRepository } from '../src/modules/hwid-user-devices/repositories/hwid-user-devices.repository';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS, EVENTS } from '../libs/contract/constants';
import { HwidUserDeviceEntity } from '../src/modules/hwid-user-devices/entities/hwid-user-device.entity';
import { HwidUserDevicesService } from '../src/modules/hwid-user-devices/hwid-user-devices.service';
import { GetUserByUniqueFieldQuery } from '../src/modules/users/queries/get-user-by-unique-field';

function createService(deviceLimit: number | null, enabled = true) {
    const devices: HwidUserDeviceEntity[] = [];
    const repository = {
        checkHwidExists: async (hwid: string) => devices.some((device) => device.hwid === hwid),
        countByUserId: async () => devices.length,
        create: async (device: HwidUserDeviceEntity) => {
            devices.push(device);
            return device;
        },
        // The repository contract checks and inserts atomically under the per-user lock.
        createWithAdvisoryLock: async (device: HwidUserDeviceEntity, limit?: number) => {
            const existing = devices.find((item) => item.hwid === device.hwid);
            if (existing) return { status: 'EXISTS', hwidDevice: existing };
            if (limit !== undefined && devices.length >= limit)
                return { status: 'LIMIT_REACHED', hwidDevice: null };
            devices.push(device);
            return { status: 'CREATED', hwidDevice: device };
        },
        findByCriteria: async () => devices,
    };
    const queryBus = {
        execute: async (query: unknown) =>
            query instanceof GetUserByUniqueFieldQuery
                ? {
                      isOk: true,
                      response: { id: 1n, hwidDeviceLimit: deviceLimit, externalSquadUuid: null },
                  }
                : { hwidSettings: { enabled, fallbackDeviceLimit: 1 } },
    };
    const emitter = new EventEmitter2();
    const added = mock.fn();
    emitter.on(EVENTS.USER_HWID_DEVICES.ADDED, added);
    return {
        service: new HwidUserDevicesService(
            emitter,
            repository as unknown as HwidUserDevicesRepository,
            queryBus as unknown as QueryBus,
        ),
        devices,
        added,
    };
}

test('manual device creation respects the limit under concurrent requests', async () => {
    const { service, devices, added } = createService(1);
    const results = await Promise.all([
        service.createUserHwidDevice({ userId: 1, hwid: 'first-device' }),
        service.createUserHwidDevice({ userId: 1, hwid: 'second-device' }),
    ]);

    assert.equal(devices.length, 1);
    assert.equal(results.filter((result) => result.isOk).length, 1);
    assert.ok(
        results.some(
            (result) => !result.isOk && result.code === ERRORS.USER_HWID_DEVICE_LIMIT_REACHED.code,
        ),
    );
    assert.equal(added.mock.callCount(), 1);
});

test('a user limit of zero allows manual device creation without a limit', async () => {
    const { service, devices } = createService(0);
    const result = await service.createUserHwidDevice({ userId: 1, hwid: 'first-device' });

    assert.equal(result.isOk, true);
    assert.equal(devices.length, 1);
});

test('a concurrent duplicate returns the duplicate error and emits one event', async () => {
    const { service, devices, added } = createService(2);
    const results = await Promise.all([
        service.createUserHwidDevice({ userId: 1, hwid: 'same-device' }),
        service.createUserHwidDevice({ userId: 1, hwid: 'same-device' }),
    ]);

    assert.equal(devices.length, 1);
    assert.equal(results.filter((result) => result.isOk).length, 1);
    assert.ok(
        results.some(
            (result) => !result.isOk && result.code === ERRORS.USER_HWID_DEVICE_ALREADY_EXISTS.code,
        ),
    );
    assert.equal(added.mock.callCount(), 1);
});

test('disabled HWID restrictions allow multiple devices', async () => {
    const { service, devices } = createService(1, false);
    const results = await Promise.all([
        service.createUserHwidDevice({ userId: 1, hwid: 'first-device' }),
        service.createUserHwidDevice({ userId: 1, hwid: 'second-device' }),
    ]);

    assert.ok(results.every((result) => result.isOk));
    assert.equal(devices.length, 2);
});
