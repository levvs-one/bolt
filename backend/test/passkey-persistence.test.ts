import type { TypedConfigService } from '../src/common/config/app-config';
import type { RawCacheService } from '../src/common/raw-cache';
import type { PasskeyRepository } from '../src/modules/admin/repositories/passkey.repository';
import type { RemnawaveSettingsEntity } from '../src/modules/remnawave-settings/entities';

import { isoCBOR } from '@simplewebauthn/server/helpers';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import type { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';

import { CACHE_KEYS, ERRORS, EVENTS, ROLE } from '../libs/contract/constants';
import { ok } from '../src/common/types';
import { UpdatePasskeyCommand } from '../src/modules/admin/commands/update-passkey';
import { UpdatePasskeyHandler } from '../src/modules/admin/commands/update-passkey/update-passkey.handler';
import { PasskeyEntity } from '../src/modules/admin/entities/passkey.entity';
import { FindPasskeyByIdAndAdminUuidQuery } from '../src/modules/admin/queries/find-passkey-by-id-and-uuid';
import { GetFirstAdminQuery } from '../src/modules/admin/queries/get-first-admin';
import { AuthService } from '../src/modules/auth/auth.service';

const RP_ID = 'panel.example.test';
const ORIGIN = `https://${RP_ID}`;
const ADMIN_UUID = 'test-admin-uuid';
const ACCESS_TOKEN_SECRET = 'test-passkey-access-secret';
const AUTHENTICATOR_DATA_LENGTH = 37;
const FLAGS_OFFSET = 32;
const COUNTER_OFFSET = 33;
const USER_PRESENT_AND_VERIFIED = 0x05;

function createService(context: TestContext, persistenceError?: Error) {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const coordinates = publicKey.export({ format: 'jwk' });
    const passkey = new PasskeyEntity({
        id: randomBytes(32).toString('base64url'),
        adminUuid: ADMIN_UUID,
        publicKey: isoCBOR.encode(
            new Map<number, number | Uint8Array>([
                [1, 2],
                [3, -7],
                [-1, 1],
                [-2, Buffer.from(coordinates.x!, 'base64url')],
                [-3, Buffer.from(coordinates.y!, 'base64url')],
            ]),
        ) as Uint8Array<ArrayBuffer>,
        counter: 1n,
        transports: 'internal',
    });
    const persist = context.mock.fn(async (update: Partial<PasskeyEntity>) => {
        if (persistenceError) throw persistenceError;
        Object.assign(passkey, update);
        return passkey;
    });
    const handler = new UpdatePasskeyHandler({ update: persist } as unknown as PasskeyRepository);
    const challenges = new Map<string, string>();
    const jwtService = new JwtService({ secret: ACCESS_TOKEN_SECRET });
    const issueToken = context.mock.method(jwtService, 'sign');
    const events = new EventEmitter2();
    const success = context.mock.fn();
    events.on(EVENTS.SERVICE.LOGIN_ATTEMPT_SUCCESS, success);
    const settings = {
        passkeySettings: { enabled: true, rpId: RP_ID, origin: ORIGIN },
    } as RemnawaveSettingsEntity;
    const service = new AuthService(
        {
            getDelString: async (key: string) => {
                const owner = challenges.get(key) ?? null;
                challenges.delete(key);
                return owner;
            },
        } as unknown as RawCacheService,
        jwtService,
        {
            getOrThrow: (key: string) => (key === 'APP_SECRET' ? ACCESS_TOKEN_SECRET : 1),
        } as TypedConfigService,
        {
            execute: async (query: unknown) => {
                if (query instanceof GetFirstAdminQuery) {
                    return ok({ uuid: ADMIN_UUID, username: 'admin' });
                }
                assert.ok(query instanceof FindPasskeyByIdAndAdminUuidQuery);
                assert.equal(query.id, passkey.id);
                assert.equal(query.adminUuid, ADMIN_UUID);
                return ok(passkey);
            },
        } as unknown as QueryBus,
        {
            execute: async (command: UpdatePasskeyCommand) => {
                assert.ok(command instanceof UpdatePasskeyCommand);
                return handler.execute(command);
            },
        } as CommandBus,
        events,
        {} as HttpService,
    );

    function authenticate(counter: number) {
        const challenge = randomBytes(32).toString('base64url');
        challenges.set(CACHE_KEYS.PASSKEY_AUTHENTICATION_CHALLENGE(challenge), ADMIN_UUID);
        const clientData = Buffer.from(
            JSON.stringify({ type: 'webauthn.get', challenge, origin: ORIGIN }),
        );
        const authenticatorData = Buffer.alloc(AUTHENTICATOR_DATA_LENGTH);
        createHash('sha256').update(RP_ID).digest().copy(authenticatorData);
        authenticatorData[FLAGS_OFFSET] = USER_PRESENT_AND_VERIFIED;
        authenticatorData.writeUInt32BE(counter, COUNTER_OFFSET);
        const signed = Buffer.concat([
            authenticatorData,
            createHash('sha256').update(clientData).digest(),
        ]);
        return service.verifyPasskeyAuthentication(
            {
                response: {
                    id: passkey.id,
                    rawId: passkey.id,
                    type: 'public-key',
                    response: {
                        clientDataJSON: clientData.toString('base64url'),
                        authenticatorData: authenticatorData.toString('base64url'),
                        signature: sign('sha256', signed, privateKey).toString('base64url'),
                    },
                    clientExtensionResults: {},
                },
            },
            settings,
            'test-ip',
            'test-agent',
        );
    }

    return { authenticate, persist, issueToken, success, passkey, jwtService };
}

for (const reason of ['Database unavailable', 'Passkey was deleted']) {
    test(`passkey authentication refuses a token when saving fails: ${reason}`, async (context) => {
        const fixture = createService(context, new Error(reason));
        const result = await fixture.authenticate(2);
        assert.equal(fixture.persist.mock.callCount(), 1);
        assert.deepEqual(result, { isOk: false, ...ERRORS.FORBIDDEN });
        assert.equal(fixture.issueToken.mock.callCount(), 0);
        assert.equal(fixture.success.mock.callCount(), 0);
        assert.equal(fixture.passkey.counter, 1n);
    });
}

test('passkey authentication saves the verified counter before issuing an administrator token', async (context) => {
    const fixture = createService(context);
    const result = await fixture.authenticate(2);
    assert.equal(result.isOk, true);
    if (!result.isOk) assert.fail('Expected an access token');
    assert.equal(fixture.passkey.counter, 2n);
    assert.ok(fixture.passkey.updatedAt instanceof Date);
    assert.equal(fixture.persist.mock.callCount(), 1);
    assert.equal(fixture.issueToken.mock.callCount(), 1);
    assert.equal(fixture.success.mock.callCount(), 1);
    assert.equal(
        fixture.jwtService.verify<{ role: string }>(result.response.accessToken).role,
        ROLE.ADMIN,
    );

    assert.deepEqual(await fixture.authenticate(2), { isOk: false, ...ERRORS.FORBIDDEN });
    assert.equal(fixture.persist.mock.callCount(), 1);
    assert.equal(fixture.issueToken.mock.callCount(), 1);
    assert.equal(fixture.success.mock.callCount(), 1);
    assert.equal((await fixture.authenticate(3)).isOk, true);
    assert.equal(fixture.passkey.counter, 3n);
});
