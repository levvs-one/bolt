import type { AxiosService } from '../src/common/axios/axios.service';

import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { SubscriptionService } from '../src/modules/subscription/subscription.service';

test('subscription responses forbid browser and shared cache storage', async () => {
    const service = new SubscriptionService({
        getSubscription: async () => ({
            subscription: Buffer.from('test subscription'),
            headers: { 'content-type': 'text/plain' },
        }),
    } as unknown as AxiosService);
    const app = express();
    app.get('/subscription', (req, res) =>
        service.serveSubscriptionPage('test-ip', req, res, 'test-short-uuid'),
    );
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const response = await fetch(`http://127.0.0.1:${address.port}/subscription`);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'test subscription');
        assert.ok(response.headers.get('cache-control')?.includes('no-store'));
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});
