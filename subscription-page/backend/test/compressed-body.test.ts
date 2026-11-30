import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const TEST_TIMEOUT_MS = 5_000;
const TRAILING_BYTES = 100 * 1024;

test(
    'compressed bodies with trailing bytes leave the HTTP server healthy',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
        const app = express();
        app.use(express.json());
        app.post('/test', (request, response) => response.json(request.body));
        const server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        try {
            const address = server.address();
            assert.ok(address && typeof address !== 'string');
            const body = Buffer.concat([
                gzipSync(Buffer.from('{}')),
                Buffer.from([0]),
                Buffer.alloc(TRAILING_BYTES, 0x58),
            ]);
            const socket = connect(address.port, '127.0.0.1');
            try {
                socket.setTimeout(TEST_TIMEOUT_MS, () =>
                    socket.destroy(new Error('HTTP response timeout')),
                );
                await once(socket, 'connect');
                const responseChunks: Buffer[] = [];
                socket.on('data', (chunk: Buffer) => responseChunks.push(chunk));
                const ended = once(socket, 'end');
                socket.write(
                    Buffer.concat([
                        Buffer.from(
                            [
                                'POST /test HTTP/1.1',
                                'Host: localhost',
                                'Content-Type: application/json',
                                'Content-Encoding: gzip',
                                'Connection: close',
                                `Content-Length: ${body.length}`,
                                '',
                                '',
                            ].join('\r\n'),
                        ),
                        body,
                    ]),
                );
                await ended;
                assert.match(Buffer.concat(responseChunks).toString(), /^HTTP\/1\.1 (200|400) /);
            } finally {
                socket.destroy();
            }

            const response = await fetch(`http://127.0.0.1:${address.port}/test`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
                body: gzipSync(Buffer.from('{"healthy":true}')),
            });
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { healthy: true });
        } finally {
            await new Promise<void>((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
            );
        }
    },
);
