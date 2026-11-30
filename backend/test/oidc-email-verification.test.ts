import type { TypedConfigService } from '../src/common/config/app-config';
import type { RawCacheService } from '../src/common/raw-cache';
import type { RemnawaveSettingsEntity } from '../src/modules/remnawave-settings/entities';

import * as arctic from 'arctic';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { HttpService } from '@nestjs/axios';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';

import { ERRORS, OAUTH2_PROVIDERS, ROLE } from '../libs/contract/constants';
import { ok } from '../src/common/types';
import { GetFirstAdminQuery } from '../src/modules/admin/queries/get-first-admin';
import { AuthService } from '../src/modules/auth/auth.service';
import { GetCachedRemnawaveSettingsQuery } from '../src/modules/remnawave-settings/queries/get-cached-remnawave-settings';

const ALLOWED_EMAIL = 'admin@example.test';
const ID_TOKEN_SECRET = 'test-oidc-provider-secret';
const ACCESS_TOKEN_SECRET = 'test-panel-access-secret';
const PROVIDERS = [
    OAUTH2_PROVIDERS.GENERIC,
    OAUTH2_PROVIDERS.KEYCLOAK,
    OAUTH2_PROVIDERS.POCKETID,
] as const;

function createService(context: TestContext, provider: (typeof PROVIDERS)[number]) {
    const claims: Record<string, unknown> = { email: ALLOWED_EMAIL };
    const tokenSigner = new JwtService({ secret: ID_TOKEN_SECRET });
    const exchange = context.mock.method(
        provider === OAUTH2_PROVIDERS.KEYCLOAK
            ? arctic.KeyCloak.prototype
            : arctic.OAuth2Client.prototype,
        'validateAuthorizationCode',
        async () => new arctic.OAuth2Tokens({ id_token: tokenSigner.sign(claims) }),
    );
    const common = {
        enabled: true,
        allowedEmails: [ALLOWED_EMAIL],
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        frontendDomain: 'panel.example.test',
    };
    const settings = {
        oauth2Settings: {
            github: common,
            yandex: common,
            pocketid: { ...common, plainDomain: 'identity.example.test' },
            keycloak: { ...common, keycloakDomain: 'identity.example.test', realm: 'test' },
            generic: {
                ...common,
                withPkce: true,
                tokenUrl: 'https://identity.example.test/token',
            },
            telegram: { ...common, allowedIds: [] },
        },
    } as unknown as RemnawaveSettingsEntity;
    const jwtService = new JwtService({ secret: ACCESS_TOKEN_SECRET });
    const sign = context.mock.method(jwtService, 'sign');
    const service = new AuthService(
        {
            getDel: async () => ({ provider, codeVerifier: 'test-pkce-verifier' }),
        } as unknown as RawCacheService,
        jwtService,
        {
            getOrThrow: (key: string) => (key === 'APP_SECRET' ? ACCESS_TOKEN_SECRET : 1),
        } as TypedConfigService,
        {
            execute: async (query: unknown) => {
                if (query instanceof GetCachedRemnawaveSettingsQuery) return settings;
                if (query instanceof GetFirstAdminQuery) {
                    return ok({ username: 'admin', uuid: 'test-admin-uuid' });
                }
                assert.fail('Unexpected auth query');
            },
        } as unknown as QueryBus,
        {} as CommandBus,
        new EventEmitter2(),
        {} as HttpService,
    );
    context.mock.method(service, 'getStatus', async () => ({
        isOk: true,
        response: {
            isLoginAllowed: true,
            authentication: { oauth2: { providers: { [provider]: true } } },
        },
    }));
    const callback = () =>
        service.oauth2Callback('test-code', 'test-state', provider, 'test-ip', 'test-agent');
    return { claims, callback, exchange, sign, jwtService };
}

for (const provider of PROVIDERS) {
    test(`${provider} refuses unverified or missing verification claims for allowed emails`, async (context) => {
        const fixture = createService(context, provider);
        for (const verified of [false, undefined, null, 'true', 1]) {
            if (verified === undefined) delete fixture.claims.email_verified;
            else fixture.claims.email_verified = verified;
            const result = await fixture.callback();
            assert.equal(result.isOk, false, String(verified));
            assert.deepEqual(result, { isOk: false, ...ERRORS.FORBIDDEN });
        }
        assert.equal(fixture.exchange.mock.callCount(), 5);
        assert.equal(fixture.sign.mock.callCount(), 0);
    });

    test(`${provider} grants an administrator token for a verified allowed email`, async (context) => {
        const fixture = createService(context, provider);
        fixture.claims.email_verified = true;
        const result = await fixture.callback();
        assert.equal(result.isOk, true);
        if (!result.isOk) assert.fail('Expected an access token');
        assert.equal(
            fixture.jwtService.verify<{ role: string }>(result.response.accessToken).role,
            ROLE.ADMIN,
        );
        assert.equal(fixture.sign.mock.callCount(), 1);
    });

    test(`${provider} preserves the independent remnawaveAccess grant`, async (context) => {
        const fixture = createService(context, provider);
        fixture.claims.email = 'grant-only@example.test';
        fixture.claims.remnawaveAccess = true;
        fixture.claims.email_verified = false;
        assert.equal((await fixture.callback()).isOk, true);
        assert.equal(fixture.sign.mock.callCount(), 1);
    });

    test(`${provider} refuses an unlisted email and a non-boolean custom grant`, async (context) => {
        const fixture = createService(context, provider);
        fixture.claims.email = 'unlisted@example.test';
        fixture.claims.email_verified = true;
        assert.equal((await fixture.callback()).isOk, false);
        fixture.claims.remnawaveAccess = 'true';
        assert.equal((await fixture.callback()).isOk, false);
        assert.equal(fixture.sign.mock.callCount(), 0);
    });
}
