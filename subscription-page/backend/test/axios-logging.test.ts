import type { TypedConfigService } from '../src/common/config/app-config';

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';

import { AxiosService } from '../src/common/axios/axios.service';

for (const action of ['getSubscriptionPageConfigByUuid', 'getSubpageConfig'] as const) {
    test(`${action} never logs credentials on an upstream authentication failure`, async (context) => {
        const server = createServer((_request, response) => {
            response.writeHead(401);
            response.end();
        }).listen(0, '127.0.0.1');
        await once(server, 'listening');
        try {
            const address = server.address();
            assert.ok(address && typeof address !== 'string');
            const settings: Record<string, string> = {
                REMNAWAVE_PANEL_URL: `http://127.0.0.1:${address.port}`,
                REMNAWAVE_API_TOKEN: 'test-api-token-regression',
                CADDY_AUTH_API_TOKEN: 'test-caddy-token-regression',
                CLOUDFLARE_ZERO_TRUST_CLIENT_ID: 'test-cloudflare-id',
                CLOUDFLARE_ZERO_TRUST_CLIENT_SECRET: 'test-cloudflare-secret-regression',
                EGAMES_COOKIE: 'test-cookie-secret-regression',
            };
            const config = {
                get: (key: string) => settings[key],
                getOrThrow: (key: string) => settings[key],
            } as unknown as TypedConfigService;
            const logs: unknown[][] = [];
            context.mock.method(Logger.prototype, 'error', (...args: unknown[]) => logs.push(args));
            const service = new AxiosService(config);
            const result =
                action === 'getSubscriptionPageConfigByUuid'
                    ? await service.getSubscriptionPageConfigByUuid('test-config')
                    : await service.getSubpageConfig('test-short-uuid', {});

            assert.equal(result.isOk, false);
            assert.ok(logs.length > 0);
            const serializedLogs = JSON.stringify(logs);
            for (const key of [
                'REMNAWAVE_API_TOKEN',
                'CADDY_AUTH_API_TOKEN',
                'CLOUDFLARE_ZERO_TRUST_CLIENT_SECRET',
                'EGAMES_COOKIE',
            ]) {
                assert.equal(serializedLogs.includes(settings[key]), false, key);
            }
            assert.ok(serializedLogs.includes('401'));
        } finally {
            await new Promise<void>((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
            );
        }
    });
}
