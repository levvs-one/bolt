import express, { type NextFunction, type Request, type Response } from 'express';
import * as jwt from 'jsonwebtoken';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { HttpException, Logger } from '@nestjs/common';

import {
    BACKEND_TOOLS_AUTH_COOKIE_NAME,
    BACKEND_TOOLS_JWT_ISSUER,
    BACKEND_TOOLS_JWT_SCOPES,
} from '../libs/contract/constants';
import { toolsAuthMiddleware } from '../src/common/middlewares/tools-auth.middleware';

const TEST_SECRET = 'tools-auth-regression-secret';

async function startServer() {
    const app = express();
    app.use(toolsAuthMiddleware(TEST_SECRET));
    app.get('/tools', (_request, response) => response.send('OK'));
    app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
        response.status(error instanceof HttpException ? error.getStatus() : 500).end();
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return { server, url: `http://127.0.0.1:${address.port}/tools` };
}

test('grants tool access without logging the OTT or the query string', async (context) => {
    const warn = context.mock.method(Logger.prototype, 'warn', () => undefined);
    const token = jwt.sign({ scope: BACKEND_TOOLS_JWT_SCOPES.OTT }, TEST_SECRET, {
        issuer: BACKEND_TOOLS_JWT_ISSUER,
        expiresIn: '1m',
    });
    const { server, url } = await startServer();
    try {
        const response = await fetch(`${url}?ott=${token}&key=sensitive-query`, {
            redirect: 'manual',
        });
        await response.arrayBuffer();

        assert.equal(response.status, 302);
        assert.equal(response.headers.get('location'), '/tools?key=sensitive-query');
        assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly/);
        assert.equal(warn.mock.callCount(), 1);
        const logs = JSON.stringify(warn.mock.calls.map((call) => call.arguments));
        assert.equal(logs.includes(token), false);
        assert.equal(logs.includes('sensitive-query'), false);
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});

test('rejects malformed tool cookies with 403 and accepts a valid access cookie', async () => {
    const { server, url } = await startServer();
    try {
        for (const cookie of ['%', '%E0%A4%A', 'invalid-token']) {
            const response = await fetch(url, {
                headers: { Cookie: `${BACKEND_TOOLS_AUTH_COOKIE_NAME}=${cookie}` },
            });
            await response.arrayBuffer();
            assert.equal(response.status, 403, cookie);
        }

        const token = jwt.sign({ scope: BACKEND_TOOLS_JWT_SCOPES.ACCESS }, TEST_SECRET, {
            issuer: BACKEND_TOOLS_JWT_ISSUER,
            expiresIn: '1m',
        });
        const response = await fetch(url, {
            headers: { Cookie: `${BACKEND_TOOLS_AUTH_COOKIE_NAME}=${encodeURIComponent(token)}` },
        });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'OK');
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});
