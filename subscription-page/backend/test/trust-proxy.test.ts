import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { configSchema } from '../src/common/config/app-config/config.schema';

const FORGED_CLIENT_IP = '198.51.100.10';

for (const trustedSubnet of ['::ffff:10.0.0.0/8', '::/1', '::ffff:10.0.0.0/104', '10.0.0.0/8']) {
    test(`does not accept a forged client IP from an untrusted proxy with ${trustedSubnet}`, async () => {
        const app = express();
        app.set('trust proxy', configSchema.shape.TRUST_PROXY.parse(trustedSubnet));
        app.get('/ip', (request, response) => response.json({ ip: request.ip }));
        const server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        try {
            const address = server.address();
            assert.ok(address && typeof address !== 'string');

            const response = await fetch(`http://127.0.0.1:${address.port}/ip`, {
                headers: { 'X-Forwarded-For': FORGED_CLIENT_IP },
            });

            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { ip: '127.0.0.1' });
        } finally {
            await new Promise<void>((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
            );
        }
    });
}
