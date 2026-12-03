import type { NextFunction, Request, Response } from 'express';

import express from 'express';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { rejectNulBytesMiddleware } from '../src/common/middlewares/reject-nul-bytes.middleware';

const NESTING_DEPTH = 20_000;
const WIDE_ARRAY_LENGTH = 200_000;
const BODY_LIMIT_BYTES = 1_048_576;

test('NUL scanning handles deep JSON without a stack overflow and preserves rejection rules', async () => {
    const app = express();
    app.use(express.json({ limit: BODY_LIMIT_BYTES }), rejectNulBytesMiddleware);
    app.post('/test', (_request, response) => response.sendStatus(204));
    app.use((error: Error, _request: Request, response: Response, _next: NextFunction) => {
        response.status(500).send(error.name);
    });
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const root = `http://127.0.0.1:${address.port}/test`;
    try {
        for (const [label, body, suffix, status] of [
            [
                'deep valid JSON',
                '['.repeat(NESTING_DEPTH) + '"value"' + ']'.repeat(NESTING_DEPTH),
                '',
                204,
            ],
            [
                'deep valid object',
                '{"value":'.repeat(NESTING_DEPTH) + '0' + '}'.repeat(NESTING_DEPTH),
                '',
                204,
            ],
            [
                'deep NUL value',
                '['.repeat(NESTING_DEPTH) + '"value\\u0000"' + ']'.repeat(NESTING_DEPTH),
                '',
                400,
            ],
            ['wide valid array', '[' + '0,'.repeat(WIDE_ARRAY_LENGTH - 1) + '0]', '', 204],
            ['NUL key', '{"key\\u0000":"value"}', '', 400],
            ['nested NUL value', '{"value":[{"nested":"\\u0000"}]}', '', 400],
            ['encoded URL NUL', '{}', '?value=%00', 400],
            ['escaped URL NUL', '{}', '?value=%5Cu0000', 400],
            ['literal escape text', '{"value":"\\\\u0000"}', '', 204],
        ] as const) {
            const response = await fetch(root + suffix, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
            });
            assert.equal(response.status, status, label);
            await response.arrayBuffer();
        }
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});
