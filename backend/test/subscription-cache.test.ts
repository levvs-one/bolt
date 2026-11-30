import 'reflect-metadata';
import type { NextFunction, Request, Response } from 'express';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Module, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { ResponseRulesEncryptionService } from '../src/modules/subscription-response-rules/services/response-rules-encryption.service';
import { SubscriptionController } from '../src/modules/subscription/controllers/subscription.controller';
import {
    SubscriptionNotFoundResponse,
    SubscriptionRawResponse,
    SubscriptionWithConfigResponse,
} from '../src/modules/subscription/models';
import { SubscriptionService } from '../src/modules/subscription/subscription.service';

@Module({
    controllers: [SubscriptionController],
    providers: [
        {
            provide: SubscriptionService,
            useValue: {
                getSubscriptionInfo: async () => ({ isOk: true, response: { username: 'alice' } }),
                getSubscriptionByShortUuid: async (_context: unknown, shortUuid: string) => {
                    if (shortUuid === 'missing') return new SubscriptionNotFoundResponse();
                    if (shortUuid === 'unavailable') throw new ServiceUnavailableException();
                    if (shortUuid === 'raw') {
                        return new SubscriptionRawResponse({
                            isFound: true,
                            user: {
                                daysLeft: 1,
                                expiresAt: new Date('2030-01-01T00:00:00Z'),
                                isActive: true,
                                shortUuid,
                                trafficLimit: '1 GB',
                                trafficUsed: '0 B',
                                lifetimeTrafficUsed: '0 B',
                                trafficLimitBytes: '1000000000',
                                trafficUsedBytes: '0',
                                lifetimeTrafficUsedBytes: '0',
                                username: 'alice',
                                userStatus: 'ACTIVE',
                                trafficLimitStrategy: 'NO_RESET',
                            },
                            links: ['vless://subscription-secret'],
                            ssConfLinks: {},
                            subscriptionUrl: 'https://subscription.example/raw',
                        });
                    }
                    return new SubscriptionWithConfigResponse({
                        body: 'personal-subscription',
                        contentType: 'text/plain',
                        headers: { 'cache-control': 'public, max-age=3600' },
                    });
                },
            },
        },
        { provide: ResponseRulesEncryptionService, useValue: {} },
    ],
})
class TestModule {}

test('public subscription routes forbid cache storage for every response format and status', async () => {
    const app = await NestFactory.create(TestModule, { logger: false });
    app.setGlobalPrefix('api');
    app.use((request: Request, _response: Response, next: NextFunction) => {
        Object.assign(request, {
            srrContext: { headersToApply: { 'Cache-Control': 'public, max-age=7200' } },
        });
        next();
    });
    await app.listen(0, '127.0.0.1');
    try {
        const url = await app.getUrl();
        for (const suffix of ['', '/mihomo']) {
            for (const [shortUuid, status] of [
                ['config', 200],
                ['raw', 200],
                ['missing', 404],
                ['unavailable', 503],
            ] as const) {
                const response = await fetch(`${url}/api/sub/${shortUuid}${suffix}`);
                await response.arrayBuffer();
                assert.equal(response.status, status);
                assert.equal(
                    response.headers.get('cache-control'),
                    'no-store, private',
                    `${shortUuid}${suffix}`,
                );
            }
        }
        const response = await fetch(`${url}/api/sub/config/info`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { response: { username: 'alice' } });
        assert.equal(response.headers.get('cache-control'), 'no-store, private');
    } finally {
        await app.close();
    }
});
