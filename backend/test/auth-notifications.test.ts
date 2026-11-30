import type { TypedConfigService } from '../src/common/config/app-config';
import type { RawCacheService } from '../src/common/raw-cache';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { HttpService } from '@nestjs/axios';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { JwtService } from '@nestjs/jwt';

import { EVENTS, OAUTH2_PROVIDERS } from '../libs/contract/constants';
import { ServiceEvent } from '../src/integration-modules/notifications/interfaces';
import { SERVICE_EVENTS_TEMPLATES } from '../src/integration-modules/notifications/telegram-bot/events/service/service.events.templates';
import { AuthService } from '../src/modules/auth/auth.service';

function createService() {
    const events: ServiceEvent[] = [];
    const emitter = new EventEmitter2();
    emitter.on(EVENTS.SERVICE.LOGIN_ATTEMPT_FAILED, (event) => events.push(event));
    const service = new AuthService(
        { getDel: async () => null } as unknown as RawCacheService,
        {} as JwtService,
        {
            getOrThrow: (key: string) => (key === 'APP_SECRET' ? 'test-secret' : 1),
        } as TypedConfigService,
        {
            execute: async () => ({ isOk: true, response: { uuid: 'test-admin' } }),
        } as unknown as QueryBus,
        {} as CommandBus,
        emitter,
        {} as HttpService,
    );
    return { service, events };
}

test('failed password login never includes the submitted password in notifications', async () => {
    const { service, events } = createService();
    mock.method(service, 'getStatus', async () => ({
        isOk: true,
        response: { isLoginAllowed: false },
    }));
    const submittedPassword = 'submitted-password-for-regression';
    await service.login(
        { username: 'admin', password: submittedPassword },
        'test-ip',
        'test-agent',
    );

    assert.equal(events.length, 1);
    assert.equal(JSON.stringify(events).includes(submittedPassword), false);
    assert.equal(Object.hasOwn(events[0].data.loginAttempt!, 'password'), false);
    assert.equal(events[0].data.loginAttempt!.ip, 'test-ip');
});

test('failed OAuth login never includes the authorization code in notifications', async () => {
    const { service, events } = createService();
    mock.method(service, 'getStatus', async () => ({
        isOk: true,
        response: { isLoginAllowed: false },
    }));
    const code = 'authorization-code-for-regression';
    await service.oauth2Callback(
        code,
        'test-state',
        OAUTH2_PROVIDERS.GITHUB,
        'test-ip',
        'test-agent',
    );

    assert.equal(events.length, 1);
    assert.equal(JSON.stringify(events).includes(code), false);
    assert.equal(events[0].data.loginAttempt!.ip, 'test-ip');
});

test('OAuth state mismatch never includes the state value in notifications', async () => {
    const { service, events } = createService();
    mock.method(service, 'getStatus', async () => ({
        isOk: true,
        response: {
            isLoginAllowed: true,
            authentication: { oauth2: { providers: { github: true } } },
        },
    }));
    const state = 'oauth-state-for-regression';
    await service.oauth2Callback(
        'test-code',
        state,
        OAUTH2_PROVIDERS.GITHUB,
        'test-ip',
        'test-agent',
    );

    assert.equal(events.length, 1);
    assert.equal(JSON.stringify(events).includes(state), false);
    assert.equal(events[0].data.loginAttempt!.ip, 'test-ip');
});

test('failed-login Telegram template has no password field', () => {
    const event = new ServiceEvent(EVENTS.SERVICE.LOGIN_ATTEMPT_FAILED, {
        loginAttempt: { username: 'admin', ip: 'test-ip', userAgent: 'test-agent' },
    });
    const template = SERVICE_EVENTS_TEMPLATES[EVENTS.SERVICE.LOGIN_ATTEMPT_FAILED](event);
    assert.ok(template);
    assert.equal(template.message.includes('Password:'), false);
});
