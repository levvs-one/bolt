import 'reflect-metadata';
import type { Request, Response } from 'express';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { QueryBus } from '@nestjs/cqrs';

import { TypedConfigService } from '../src/common/config/app-config/typed-config.service';
import { ResponseRulesMiddleware } from '../src/modules/subscription-response-rules/middleware/response-rules.middleware';
import { ResponseRulesMatcherService } from '../src/modules/subscription-response-rules/services/response-rules-matcher.service';
import { ResponseRulesParserService } from '../src/modules/subscription-response-rules/services/response-rules-parser.service';

const MATCH_TIMEOUT_MS = 250;
const CHILD_TIMEOUT_MS = 5_000;
const ATTACK_HEADER_LENGTH = 512;
const timeoutChild = process.env.BOLT_EXTENDED_CLIENT_TIMEOUT_CHILD === '1';

@Module({
    providers: [
        ResponseRulesMiddleware,
        ResponseRulesMatcherService,
        ResponseRulesParserService,
        { provide: TypedConfigService, useValue: { getOrThrow: () => MATCH_TIMEOUT_MS } },
        { provide: QueryBus, useValue: { execute: async () => ({}) } },
    ],
})
class TestModule {}

async function createApp(patterns?: string[]) {
    const app = await NestFactory.create(TestModule, { logger: false });
    const responseRules = await app.get(ResponseRulesParserService).parseConfig({
        version: '1',
        rules: [
            {
                name: 'extended-clients',
                enabled: true,
                operator: 'AND',
                conditions: [],
                responseType: 'MIHOMO',
                responseModifications: { additionalExtendedClientsRegex: patterns },
            },
        ],
    });
    app.get(QueryBus).execute = async () => ({ responseRules });
    const middleware = app.get(ResponseRulesMiddleware);
    app.use(middleware.use.bind(middleware));
    app.use((req: Request, res: Response) => {
        res.json((req as Parameters<ResponseRulesMiddleware['use']>[0]).srrContext);
    });
    await app.listen(0, '127.0.0.1');
    return app;
}

if (timeoutChild) {
    test('a timed-out additional client regex denies the request and permits the next request', async () => {
        const app = await createApp(['^(a+)+$', '^Custom/']);
        try {
            const url = await app.getUrl();
            const blocked = await fetch(url, {
                headers: { 'user-agent': 'a'.repeat(ATTACK_HEADER_LENGTH - 1) + '!' },
            });
            await blocked.arrayBuffer();
            assert.equal(blocked.status, 403);
            const next = await fetch(url, { headers: { 'user-agent': 'Custom/1' } });
            assert.equal(next.status, 200);
            assert.equal((await next.json()).isExtendedClient, true);
        } finally {
            await app.close();
        }
    });
} else {
    test('additional extended client regexes cannot block the API process', () => {
        const childEnvironment: NodeJS.ProcessEnv = {
            ...process.env,
            BOLT_EXTENDED_CLIENT_TIMEOUT_CHILD: '1',
        };
        // A standalone child must not inherit the test runner's binary IPC output mode.
        delete childEnvironment.NODE_TEST_CONTEXT;
        const child = spawnSync(process.execPath, [__filename], {
            env: childEnvironment,
            encoding: 'utf8',
            timeout: CHILD_TIMEOUT_MS,
            windowsHide: true,
        });
        assert.equal(child.status, 0, child.error?.message ?? child.stderr + child.stdout);
    });

    for (const patterns of [undefined, [], ['(?<=Custom/)\\d+$', '^\\S+/Extended$']]) {
        test(`extended clients retain JavaScript regex semantics with ${JSON.stringify(patterns)}`, async () => {
            const app = await createApp(patterns);
            try {
                const url = await app.getUrl();
                for (const [userAgent, expected] of [
                    ['Custom/1', Boolean(patterns?.length)],
                    ['Custom/Extended', Boolean(patterns?.length)],
                    ['Happ/1.0', true],
                    ['Ordinary/1.0', false],
                ] as const) {
                    const response = await fetch(url, { headers: { 'user-agent': userAgent } });
                    assert.equal(response.status, 200);
                    assert.equal((await response.json()).isExtendedClient, expected, userAgent);
                }
            } finally {
                await app.close();
            }
        });
    }
}
