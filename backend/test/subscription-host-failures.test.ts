import type { TypedConfigService } from '../src/common/config/app-config';
import type { ResponseRulesMatcherService } from '../src/modules/subscription-response-rules/services/response-rules-matcher.service';
import type { XrayGeneratorService } from '../src/modules/subscription-template/generators/xray.generator.service';
import type { RenderTemplatesService } from '../src/modules/subscription-template/render-templates.service';
import type { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UsersQueuesService } from '../src/queue/_users';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { GetHostsForUserQuery } from '../src/modules/hosts/queries/get-hosts-for-user';
import { ResponseRulesEncryptionService } from '../src/modules/subscription-response-rules/services/response-rules-encryption.service';
import { SubscriptionSettingsEntity } from '../src/modules/subscription-settings/entities/subscription-settings.entity';
import { GetCachedSubscriptionSettingsQuery } from '../src/modules/subscription-settings/queries/get-cached-subscrtipion-settings';
import { SubscriptionController } from '../src/modules/subscription/controllers/subscription.controller';
import { SubscriptionService } from '../src/modules/subscription/subscription.service';
import { BaseUserEntity, UserEntity } from '../src/modules/users/entities';
import { UserTrafficEntity } from '../src/modules/users/entities/user-traffic.entity';
import { GetUserByUniqueFieldQuery } from '../src/modules/users/queries/get-user-by-unique-field';
import { GetUsersWithPaginationQuery } from '../src/modules/users/queries/get-users-with-pagination';

function createService(hostsFail: boolean, hwidEnabled = false) {
    const user = new UserEntity(
        Object.assign(
            new BaseUserEntity({
                id: 1n,
                username: 'alice',
                shortUuid: 'test-subscription',
                status: 'ACTIVE',
                expireAt: new Date('2030-01-01T00:00:00Z'),
                trafficLimitBytes: 0n,
                trafficLimitStrategy: 'NO_RESET',
            }),
            new UserTrafficEntity({ id: 1n, usedTrafficBytes: 0n, lifetimeUsedTrafficBytes: 0n }),
        ),
    );
    const settings = new SubscriptionSettingsEntity({
        hwidSettings: { enabled: hwidEnabled, fallbackDeviceLimit: 1, maxDevicesAnnounce: null },
    });
    const resolve = mock.fn(async () => []);
    const generate = mock.fn(() => []);
    const execute = mock.fn(async (query: unknown) => {
        if (query instanceof GetHostsForUserQuery) {
            // A paginated response must fail even if another user's lookup succeeded.
            return hostsFail && query.userId === 1n ? fail(ERRORS.INTERNAL_SERVER_ERROR) : ok([]);
        }
        if (query instanceof GetCachedSubscriptionSettingsQuery) return settings;
        if (query instanceof GetUserByUniqueFieldQuery) return ok(user);
        if (query instanceof GetUsersWithPaginationQuery)
            return ok({
                users: [user, { ...user, id: 2n }],
                total: 2,
            });
        throw new Error('Unexpected query');
    });
    const service = new SubscriptionService(
        { execute } as unknown as QueryBus,
        { getOrThrow: () => 'subscription.example.test' } as unknown as TypedConfigService,
        {} as CommandBus,
        new EventEmitter2(),
        {} as RenderTemplatesService,
        { resolveProxyConfig: resolve } as unknown as ResolveProxyConfigService,
        { generateLinks: generate } as unknown as XrayGeneratorService,
        {} as UsersQueuesService,
        {} as ResponseRulesMatcherService,
        {} as SumiUsersRepository,
        {} as SumiSettingsService,
    );
    return { service, user, settings, resolve, generate, execute };
}

for (const authenticated of [false, true]) {
    test(`subscription metadata rejects failed host queries with authenticated=${authenticated}`, async () => {
        const fixture = createService(true, authenticated);
        assert.deepEqual(
            await fixture.service.getSubscriptionInfo({
                userEntity: fixture.user,
                subscriptionSettingsRaw: fixture.settings,
                authenticated,
            }),
            fail(ERRORS.GET_ALL_HOSTS_ERROR),
        );
        assert.equal(fixture.resolve.mock.callCount(), 0);
        assert.equal(fixture.generate.mock.callCount(), 0);
    });
}

test('connection keys reject failed host queries before generating empty keys', async () => {
    const fixture = createService(true);
    assert.deepEqual(
        await fixture.service.getConnectionKeysByUserId(1),
        fail(ERRORS.GET_ALL_HOSTS_ERROR),
    );
    assert.equal(fixture.resolve.mock.callCount(), 0);
    assert.equal(fixture.generate.mock.callCount(), 0);
});

test('paginated subscriptions reject a failed host query instead of returning partial data', async () => {
    const fixture = createService(true);
    assert.deepEqual(
        await fixture.service.getAllSubscriptions({ start: 0, size: 2 }),
        fail(ERRORS.GETTING_ALL_SUBSCRIPTIONS_ERROR),
    );
});

test('a successful empty host result still returns subscription metadata and keys', async () => {
    const fixture = createService(false);
    const info = await fixture.service.getSubscriptionInfo({
        userEntity: fixture.user,
        authenticated: true,
    });
    assert.equal(info.isOk, true);
    if (info.isOk) {
        assert.deepEqual(info.response.links, []);
        assert.equal(info.response.user.username, 'alice');
    }
    const keys = await fixture.service.getConnectionKeysByUserId(1);
    assert.equal(keys.isOk, true);
    if (keys.isOk)
        assert.deepEqual(
            { ...keys.response },
            { enabledKeys: [], disabledKeys: [], hiddenKeys: [] },
        );
    const subscriptions = await fixture.service.getAllSubscriptions({ start: 0, size: 2 });
    assert.equal(subscriptions.isOk, true);
    if (subscriptions.isOk) {
        assert.equal(subscriptions.response.total, 2);
        assert.equal(subscriptions.response.subscriptions.length, 2);
    }
});

test('unauthenticated HWID metadata still hides keys without querying hosts', async () => {
    const fixture = createService(true, true);
    const info = await fixture.service.getSubscriptionInfo({
        userEntity: fixture.user,
        authenticated: false,
    });
    assert.equal(info.isOk, true);
    if (info.isOk) assert.deepEqual(info.response.links, []);
    assert.equal(
        fixture.execute.mock.calls.some(
            (call) => call.arguments[0] instanceof GetHostsForUserQuery,
        ),
        false,
    );
    assert.equal(fixture.resolve.mock.callCount(), 0);
    assert.equal(fixture.generate.mock.callCount(), 0);
});

test('public subscription metadata returns HTTP 500 after a failed host lookup', async () => {
    const fixture = createService(true);
    @Module({
        controllers: [SubscriptionController],
        providers: [
            { provide: SubscriptionService, useValue: fixture.service },
            { provide: ResponseRulesEncryptionService, useValue: {} },
        ],
    })
    class TestModule {}
    const app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    try {
        const response = await fetch(`${await app.getUrl()}/api/sub/test-subscription/info`);
        assert.equal(response.status, 500);
        const body = await response.text();
        assert.ok(body.includes(ERRORS.GET_ALL_HOSTS_ERROR.code));
        assert.equal(body.includes('subscriptionUrl'), false);
    } finally {
        await app.close();
    }
});
