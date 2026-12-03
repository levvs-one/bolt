import type { TypedConfigService } from '../src/common/config/app-config';
import type { RawCacheService } from '../src/common/raw-cache';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { HttpService } from '@nestjs/axios';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { JwtService } from '@nestjs/jwt';

import { OAUTH2_PROVIDERS } from '../libs/contract/constants';
import { ok } from '../src/common/types';
import { GetFirstAdminQuery } from '../src/modules/admin/queries/get-first-admin';
import { AuthService } from '../src/modules/auth/auth.service';
import { GetCachedRemnawaveSettingsQuery } from '../src/modules/remnawave-settings/queries/get-cached-remnawave-settings';

const TELEGRAM_ID = '987654321';

for (const [id, allowedIds, allowed] of [
    [987654321, [TELEGRAM_ID], true],
    [TELEGRAM_ID, [TELEGRAM_ID], true],
    [987654321, ['123456789'], false],
    [1.5, ['1.5'], false],
    [Number.MAX_SAFE_INTEGER + 1, [String(Number.MAX_SAFE_INTEGER + 1)], false],
    [-1, ['-1'], false],
    [0, ['0'], false],
    [undefined, [TELEGRAM_ID], false],
    [null, [TELEGRAM_ID], false],
    [true, ['true'], false],
] as const) {
    test(`Telegram OAuth normalizes id=${JSON.stringify(id)} and enforces its allowlist=${allowedIds.join(',')}`, async (context) => {
        const claims = {
            iss: 'https://oauth.telegram.org',
            aud: 'synthetic-client',
            sub: TELEGRAM_ID,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
            id,
        };
        const idToken = [
            Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url'),
            Buffer.from(JSON.stringify(claims)).toString('base64url'),
            'synthetic-signature',
        ].join('.');
        const exchange = context.mock.method(
            globalThis,
            'fetch',
            async (input: RequestInfo | URL) => {
                const request = input instanceof Request ? input : new Request(input);
                assert.equal(request.url, 'https://oauth.telegram.org/token');
                assert.equal(request.method, 'POST');
                assert.equal(
                    new URLSearchParams(await request.text()).get('code_verifier'),
                    'synthetic-verifier',
                );
                return Response.json({
                    access_token: 'synthetic-access-token',
                    token_type: 'Bearer',
                    id_token: idToken,
                });
            },
        );
        const sign = mock.fn(() => 'synthetic-admin-jwt');
        const service = new AuthService(
            {
                getDel: async () => ({
                    provider: OAUTH2_PROVIDERS.TELEGRAM,
                    codeVerifier: 'synthetic-verifier',
                }),
            } as unknown as RawCacheService,
            { sign } as unknown as JwtService,
            {
                getOrThrow: (name: string) => (name === 'APP_SECRET' ? 'synthetic-secret' : 12),
            } as unknown as TypedConfigService,
            {
                execute: async (query: unknown) => {
                    if (query instanceof GetFirstAdminQuery)
                        return ok({ username: 'admin', uuid: 'admin-uuid' });
                    assert.ok(query instanceof GetCachedRemnawaveSettingsQuery);
                    return {
                        oauth2Settings: {
                            github: { allowedEmails: [] },
                            pocketid: { allowedEmails: [] },
                            yandex: { allowedEmails: [] },
                            keycloak: { allowedEmails: [] },
                            generic: { allowedEmails: [] },
                            telegram: {
                                clientId: 'synthetic-client',
                                clientSecret: 'synthetic-client-secret',
                                frontendDomain: 'panel.example.test',
                                allowedIds,
                            },
                        },
                    };
                },
            } as unknown as QueryBus,
            {} as CommandBus,
            new EventEmitter2(),
            {} as HttpService,
        );
        context.mock.method(service, 'getStatus', async () =>
            ok({
                isLoginAllowed: true,
                authentication: { oauth2: { providers: { telegram: true } } },
            }),
        );

        const result = await service.oauth2Callback(
            'synthetic-code',
            'synthetic-state',
            OAUTH2_PROVIDERS.TELEGRAM,
            '127.0.0.1',
            'test',
        );
        assert.equal(result.isOk, allowed);
        assert.equal(sign.mock.callCount(), allowed ? 1 : 0);
        assert.equal(exchange.mock.callCount(), 1);
        if (result.isOk) assert.equal(result.response.accessToken, 'synthetic-admin-jwt');
    });
}
