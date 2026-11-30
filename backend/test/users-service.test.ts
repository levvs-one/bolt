import type { TypedConfigService } from '../src/common/config/app-config';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { IUpdateUserDto } from '../src/modules/users/interfaces';
import type { UsersRepository } from '../src/modules/users/repositories/users.repository';
import type { UsersQueuesService } from '../src/queue/_users';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { CommandBus, EventBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { EVENTS, TUsersStatus, USERS_STATUS } from '../libs/contract/constants';
import { AddUserToNodeEvent } from '../src/modules/nodes/events/add-user-to-node';
import { UpdateUserWithServiceCommand } from '../src/modules/users/commands/update-user-with-service';
import { UpdateUserWithServiceHandler } from '../src/modules/users/commands/update-user-with-service/update-user-with-service.handler';
import { UsersService } from '../src/modules/users/users.service';
import { USERS_JOB_NAMES } from '../src/queue/_users/constants/users-job-name.constant';
import { UsersModifyManyQueueProcessor } from '../src/queue/_users/processors/modify-many-users.processor';

const DAY_MS = 24 * 60 * 60 * 1000;

for (const scenario of [
    { offset: DAY_MS, disabled: false, expected: USERS_STATUS.ACTIVE },
    { offset: DAY_MS, disabled: true, expected: USERS_STATUS.DISABLED },
    { offset: -DAY_MS, disabled: false, expected: USERS_STATUS.LIMITED },
]) {
    test(`queued expiration ${scenario.offset} and disable=${scenario.disabled} keeps status ${scenario.expected}`, async () => {
        const fixture = createService(USERS_STATUS.LIMITED, true);
        const handler = new UpdateUserWithServiceHandler(fixture.service);
        const processor = new UsersModifyManyQueueProcessor({
            execute: (command: UpdateUserWithServiceCommand) => handler.execute(command),
        } as unknown as CommandBus);
        const expireAt = new Date(Date.now() + scenario.offset).toISOString();
        const payload = JSON.parse(
            JSON.stringify({
                userId: 1,
                fields: {
                    expireAt,
                    trafficLimitBytes: '2000',
                    ...(scenario.disabled && { status: USERS_STATUS.DISABLED }),
                },
            }),
        );

        await processor.process({ name: USERS_JOB_NAMES.UPDATE_MANY_USERS, data: payload } as Job);

        assert.equal(fixture.state.status, scenario.expected);
        assert.ok(fixture.state.expireAt instanceof Date);
        assert.equal(fixture.state.expireAt.toISOString(), expireAt);
        assert.equal(
            fixture.published.filter(({ event }) => event instanceof AddUserToNodeEvent).length,
            scenario.expected === USERS_STATUS.ACTIVE ? 1 : 0,
        );
    });
}

function createService(status: TUsersStatus, expired = false, failSave = false) {
    const state = {
        id: 1n,
        status,
        expireAt: new Date(Date.now() + (expired ? -DAY_MS : DAY_MS)),
        trafficLimitBytes: 1000n,
        activeInternalSquads: [],
        userTraffic: { usedTrafficBytes: 1000n },
    };
    const published: { event: unknown; status: TUsersStatus }[] = [];
    const emitter = new EventEmitter2();
    const enabled = mock.fn();
    const reset = mock.fn();
    emitter.on(EVENTS.USER.ENABLED, enabled);
    emitter.on(EVENTS.USER.TRAFFIC_RESET, reset);
    const save = mock.fn(async (_id: bigint, _resetAt: Date, nextStatus?: TUsersStatus) => {
        if (failSave) throw new Error('Database unavailable');
        if (nextStatus !== undefined) state.status = nextStatus;
        state.userTraffic.usedTrafficBytes = 0n;
    });
    const repository = {
        getPartialUserByUniqueFields: async () => ({ ...state }),
        findUniqueByCriteria: async () => ({ ...state }),
        updateStatusAndTrafficAndResetAt: save,
        update: async (changes: IUpdateUserDto) => {
            if (changes.status !== undefined) state.status = changes.status;
            if (changes.trafficLimitBytes !== undefined)
                state.trafficLimitBytes = changes.trafficLimitBytes;
            if (changes.expireAt !== undefined) state.expireAt = changes.expireAt;
            return { ...state };
        },
    };
    const service = new UsersService(
        repository as unknown as UsersRepository,
        {
            publish: (event: unknown) => published.push({ event, status: state.status }),
        } as unknown as EventBus,
        emitter,
        {} as QueryBus,
        {
            getOrThrow: (key: string) => (key === 'SHORT_UUID_METHOD' ? 'uuid' : 16),
        } as unknown as TypedConfigService,
        {} as UsersQueuesService,
        {} as SumiUsersRepository,
    );
    return { service, state, published, enabled, reset, save };
}

test('manual traffic reset keeps an expired limited user blocked', async () => {
    const fixture = createService(USERS_STATUS.LIMITED, true);
    const result = await fixture.service.resetUserTraffic(1);

    assert.equal(result.isOk, true);
    assert.equal(fixture.state.status, USERS_STATUS.LIMITED);
    assert.equal(fixture.state.userTraffic.usedTrafficBytes, 0n);
    assert.equal(fixture.published.length, 0);
    assert.equal(fixture.enabled.mock.callCount(), 0);
    assert.equal(fixture.reset.mock.callCount(), 1);
});

test('manual traffic reset notifies nodes only after saving the active status', async () => {
    const fixture = createService(USERS_STATUS.LIMITED);
    const result = await fixture.service.resetUserTraffic(1);

    assert.equal(result.isOk, true);
    assert.equal(fixture.published.length, 1);
    assert.ok(fixture.published[0].event instanceof AddUserToNodeEvent);
    assert.equal(fixture.published[0].status, USERS_STATUS.ACTIVE);
    assert.equal(fixture.enabled.mock.callCount(), 1);
});

test('failed traffic reset does not enable the user on nodes', async () => {
    const fixture = createService(USERS_STATUS.LIMITED, false, true);
    const result = await fixture.service.resetUserTraffic(1);

    assert.equal(result.isOk, false);
    assert.equal(fixture.state.status, USERS_STATUS.LIMITED);
    assert.equal(fixture.published.length, 0);
    assert.equal(fixture.enabled.mock.callCount(), 0);
});

test('explicit disable wins over an increased traffic limit', async () => {
    const fixture = createService(USERS_STATUS.LIMITED);
    const result = await fixture.service.updateUser({
        id: 1,
        status: USERS_STATUS.DISABLED,
        trafficLimitBytes: 2000,
    });

    assert.equal(result.isOk, true);
    assert.equal(fixture.state.status, USERS_STATUS.DISABLED);
    assert.equal(
        fixture.published.filter(({ event }) => event instanceof AddUserToNodeEvent).length,
        0,
    );
});

test('an expired user can be explicitly disabled through PATCH', async () => {
    const fixture = createService(USERS_STATUS.EXPIRED, true);
    const result = await fixture.service.updateUser({ id: 1, status: USERS_STATUS.DISABLED });

    assert.equal(result.isOk, true);
    assert.equal(fixture.state.status, USERS_STATUS.DISABLED);
});

test('increasing traffic quota does not implicitly extend an expired subscription', async () => {
    const fixture = createService(USERS_STATUS.LIMITED, true);
    const result = await fixture.service.updateUser({ id: 1, trafficLimitBytes: 2000 });

    assert.equal(result.isOk, true);
    assert.equal(fixture.state.status, USERS_STATUS.LIMITED);
    assert.equal(
        fixture.published.filter(({ event }) => event instanceof AddUserToNodeEvent).length,
        0,
    );
});

for (const scenario of [
    { used: 3000n, limit: 2000, expected: USERS_STATUS.LIMITED },
    { used: 2000n, limit: 2000, expected: USERS_STATUS.LIMITED },
    { used: 1999n, limit: 2000, expected: USERS_STATUS.ACTIVE },
    { used: 500n, limit: 700, expected: USERS_STATUS.ACTIVE },
    { used: 3000n, limit: 0, expected: USERS_STATUS.ACTIVE },
]) {
    test(`quota ${scenario.limit} with ${scenario.used} used keeps the correct status`, async () => {
        const fixture = createService(USERS_STATUS.LIMITED);
        fixture.state.userTraffic.usedTrafficBytes = scenario.used;
        const result = await fixture.service.updateUser({
            id: 1,
            trafficLimitBytes: scenario.limit,
        });

        assert.equal(result.isOk, true);
        assert.equal(fixture.state.status, scenario.expected);
    });
}
