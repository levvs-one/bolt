import express, { type Request, type Response } from 'express';
import morgan from 'morgan';
import { ZodValidationException } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { z } from 'zod';

import { type ArgumentsHost, Logger } from '@nestjs/common';

import { CatchAllExceptionFilter } from '../src/common/exception/catch-all-exception-filter';
import { HttpExceptionFilter } from '../src/common/exception/http-exception.filter';
import { HttpExceptionWithErrorCodeType } from '../src/common/exception/http-exeception-with-error-code.type';
import { PublicHttpExceptionFilter } from '../src/common/exception/public-http-exception.filter';
import { httpLogFormat } from '../src/common/utils/filter-logs/filter-logs';

test('HTTP access logs keep route and status without subscription URLs or secret headers', async () => {
    const logs: string[] = [];
    const app = express();
    app.use(morgan(httpLogFormat, { stream: { write: (line) => logs.push(line) } }));
    app.get('/api/sub/:shortUuid', (_request, response) => response.send('OK'));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        for (const path of ['/api/sub/access-secret', '/unmatched/access-secret']) {
            const response = await fetch(
                `http://127.0.0.1:${address.port}${path}?token=query-secret`,
                {
                    headers: {
                        Referer: 'https://subscription.example/referrer-secret',
                        Authorization: 'Bearer authorization-secret',
                        Cookie: 'session=cookie-secret',
                        'User-Agent': 'https://subscription.example/user-agent-secret',
                    },
                },
            );
            await response.arrayBuffer();
        }
        assert.equal(logs.length, 2);
        assert.doesNotMatch(
            logs.join('\n'),
            /access-secret|query-secret|referrer-secret|authorization-secret|cookie-secret|user-agent-secret/,
        );
        assert.match(logs[0], /GET \/api\/sub\/:shortUuid HTTP\/1\.1" 200/);
        assert.match(logs[1], /GET \[unmatched\] HTTP\/1\.1" 404/);
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});

test('exception logs retain the route pattern without subscription IDs, query tokens or headers', async (context) => {
    const errors = context.mock.method(Logger.prototype, 'error', () => undefined);
    const validation = z.object({ value: z.string() }).safeParse({ value: 1 });
    assert.equal(validation.success, false);
    const validationError = new ZodValidationException(validation.error!);
    const serveError = (request: Request, response: Response) => {
        const host = {
            switchToHttp: () => ({
                getRequest: () => request,
                getResponse: () => response,
            }),
        } as ArgumentsHost;
        const kind =
            typeof request.params.kind === 'string' ? request.params.kind : 'catch-all-zod';
        const exception = kind.endsWith('zod')
            ? validationError
            : new HttpExceptionWithErrorCodeType(
                  'Rejected request',
                  'E400',
                  kind === 'public' ? 403 : 400,
              );
        if (kind.startsWith('public')) new PublicHttpExceptionFilter().catch(exception, host);
        else if (kind === 'catch-all-error')
            new CatchAllExceptionFilter().catch(new Error('Unexpected failure'), host);
        else if (kind === 'catch-all-zod') new CatchAllExceptionFilter().catch(exception, host);
        else new HttpExceptionFilter().catch(exception, host);
    };
    const app = express();
    app.get('/api/sub/:shortUuid/:kind', serveError);
    app.use(serveError);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const url = `http://127.0.0.1:${address.port}`;
        for (const [kind, status] of [
            ['http', 400],
            ['http-zod', 400],
            ['public', 403],
            ['public-zod', 400],
            ['catch-all-zod', 400],
            ['catch-all-error', 500],
        ] as const) {
            const response = await fetch(
                `${url}/api/sub/subscription-secret/${kind}?token=query-secret`,
                {
                    headers: {
                        Referer: 'https://subscription.example/referrer-secret',
                        Cookie: 'session=cookie-secret',
                    },
                },
            );
            assert.equal(response.status, status);
            const body = await response.json();
            if (kind === 'http' || kind === 'public' || kind === 'catch-all-error') {
                assert.equal(body.path, `/api/sub/subscription-secret/${kind}?token=query-secret`);
            }
        }
        const response = await fetch(`${url}/unmatched/subscription-secret?token=query-secret`);
        assert.equal(response.status, 400);
        await response.arrayBuffer();

        assert.equal(errors.mock.callCount(), 7);
        const logs = errors.mock.calls.map(({ arguments: args }) => args[0]);
        assert.doesNotMatch(
            JSON.stringify(logs),
            /subscription-secret|query-secret|referrer-secret|cookie-secret/,
        );
        assert.deepEqual(
            logs.filter((entry) => !(entry instanceof Error)).map((entry) => entry.path),
            [...Array(5).fill('/api/sub/:shortUuid/:kind'), '[unmatched]'],
        );
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});
