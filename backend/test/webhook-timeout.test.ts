import type { TypedConfigService } from '../src/common/config/app-config';
import type { Job } from 'bullmq';

import axios from 'axios';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';

import { configSchema } from '../src/common/config/app-config/config.schema';
import { WebhookLoggerJobNames } from '../src/queue/notifications/webhook-logger/enums';
import { WebhookLoggerQueueProcessor } from '../src/queue/notifications/webhook-logger/webhook-logger.processor';

const REQUEST_TIMEOUT_MS = 50;
const ATTEMPTS = 4;
const TEST_TIMEOUT_MS = 5_000;
const SECRET = 'syntheticWebhookSecretForLocalTests';
const PAYLOAD = JSON.stringify({ event: 'test' });
const TIMESTAMP = '2026-03-01T00:00:00Z';

for (const recover of [false, true]) {
    test(
        `a stalled webhook is bounded and ${recover ? 'the last retry can succeed' : 'exhaustion fails the job'}`,
        { timeout: TEST_TIMEOUT_MS },
        async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            context.mock.timers.enable({ apis: ['setInterval'] });
            const closed = Array.from({ length: ATTEMPTS }, () => Promise.withResolvers<void>());
            let attempts = 0;
            const receivedSignatures: unknown[] = [];
            const server = createServer((request, response) => {
                const attempt = attempts++;
                receivedSignatures.push(request.headers['x-remnawave-signature']);
                response.on('close', () => closed[attempt].resolve());
                request.resume();
                if (recover && attempts === ATTEMPTS) response.end('ok');
            });
            await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
            const address = server.address();
            assert.ok(address && typeof address !== 'string');
            const processor = new WebhookLoggerQueueProcessor(
                new HttpService(axios.create({ proxy: false })),
                {
                    get: () => SECRET,
                    getOrThrow: () => REQUEST_TIMEOUT_MS,
                } as unknown as TypedConfigService,
            );
            const job = {
                name: WebhookLoggerJobNames.sendWebhook,
                data: {
                    url: `http://127.0.0.1:${address.port}/webhook`,
                    payload: PAYLOAD,
                    timestamp: TIMESTAMP,
                },
            } as Job;
            try {
                const result = processor.process(job).catch((error: unknown) => error);
                for (let attempt = 0; attempt < ATTEMPTS - 1; attempt++) {
                    await closed[attempt].promise;
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    context.mock.timers.runAll();
                }
                const outcome = await result;
                if (recover) assert.deepEqual(outcome, { isOk: true });
                else assert.ok(outcome instanceof Error);
                assert.equal(attempts, ATTEMPTS);
                assert.deepEqual(
                    receivedSignatures,
                    Array(ATTEMPTS).fill(
                        createHmac('sha256', SECRET).update(PAYLOAD).digest('hex'),
                    ),
                );
            } finally {
                server.closeAllConnections();
                await new Promise<void>((resolve, reject) =>
                    server.close((error) => (error ? reject(error) : resolve())),
                );
            }
        },
    );
}

test('webhook request timeout rejects values that disable or overflow Node timers', () => {
    const schema = configSchema.shape.WEBHOOK_REQUEST_TIMEOUT_MS;
    for (const value of ['0', '-1', 'NaN', 'Infinity', '1.5', '1000suffix', '2147483648', '']) {
        assert.equal(schema.safeParse(value).success, false, value);
    }
    assert.equal(schema.parse(undefined), 10_000);
    assert.equal(schema.parse('1'), 1);
    assert.equal(schema.parse('2147483647'), 2_147_483_647);
});
