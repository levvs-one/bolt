import express from 'express';
import morgan from 'morgan';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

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
