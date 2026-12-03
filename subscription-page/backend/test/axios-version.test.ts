import type { TypedConfigService } from '../src/common/config/app-config';

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import pkg from '../package.json';
import { AxiosService } from '../src/common/axios/axios.service';

test('panel requests include the compiled subscription page version from the first request', async () => {
    const versions: unknown[] = [];
    const server = createServer((request, response) => {
        versions.push(request.headers['x-subpage-version']);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ response: {} }));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const settings: Record<string, string> = {
            REMNAWAVE_PANEL_URL: `http://127.0.0.1:${address.port}`,
            REMNAWAVE_API_TOKEN: 'test-token',
        };
        const service = new AxiosService({
            get: (key: string) => settings[key],
            getOrThrow: (key: string) => settings[key],
        } as unknown as TypedConfigService);
        assert.equal((await service.getUserByUsername('127.0.0.1', 'test-user')).isOk, true);
        assert.deepEqual(versions, [pkg.version]);
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});
