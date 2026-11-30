import type { AxiosService } from '../src/common/axios/axios.service';
import type { TypedConfigService } from '../src/common/config/app-config';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { MarzbanService } from '../src/modules/marzban/marzban.service';

const legacySecret = 'legacy-secret-for-regression';
const tokenBody = Buffer.from('test-user,1234567890').toString('base64url');
const signature = createHash('sha256')
    .update(tokenBody + legacySecret)
    .digest('base64url')
    .slice(0, 10);

function createService() {
    return new MarzbanService(
        {
            get: (key: string) => (key === 'MARZBAN_LEGACY_SECRET_KEY' ? legacySecret : undefined),
            getOrThrow: () => true,
        } as unknown as TypedConfigService,
        new JwtService(),
        {
            getUserByUsername: async () => ({
                isOk: true,
                response: { response: { shortUuid: 'test-short-uuid', subRevokedAt: null } },
            }),
        } as unknown as AxiosService,
    );
}

test('invalid Marzban links never log a signing secret or the bearer token', async (context) => {
    const messages: string[] = [];
    context.mock.method(Logger.prototype, 'debug', (message: unknown) =>
        messages.push(String(message)),
    );
    const token = tokenBody + 'invalidsig';
    await createService().resolveShortUuid(token, 'test-ip');

    const logs = messages.join('\n');
    assert.equal(logs.includes(legacySecret), false);
    assert.equal(logs.includes(token), false);
    assert.equal(logs.includes(signature), false);
});

test('valid Marzban links resolve without logging tokens or signatures', async (context) => {
    const messages: string[] = [];
    context.mock.method(Logger.prototype, 'debug', (message: unknown) =>
        messages.push(String(message)),
    );
    const token = tokenBody + signature;
    const result = await createService().resolveShortUuid(token, 'test-ip');

    assert.deepEqual(result, { dropConnection: false, shortUuid: 'test-short-uuid' });
    const logs = messages.join('\n');
    assert.equal(logs.includes(legacySecret), false);
    assert.equal(logs.includes(token), false);
    assert.equal(logs.includes(signature), false);
});
