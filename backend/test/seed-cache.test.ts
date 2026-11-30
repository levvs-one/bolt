import Redis from 'ioredis';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import {
    CACHE_KEYS,
    EXPORT_TO_STREAM_KEYS,
    INTERNAL_CACHE_KEYS,
    RAW_CACHE_INVALIDATION_CHANNEL,
    SUBSCRIPTION_TEMPLATE_TYPE,
} from '../libs/contract/constants';
import { clearRedisCache } from '../prisma/seed/clear-redis-cache';

const redisUrl = process.env.TEST_REDIS_URL;
const TEST_TIMEOUT_MS = 5_000;

test(
    'startup cache invalidation preserves queued jobs, traffic and login state across repeated starts',
    { skip: !redisUrl, timeout: TEST_TIMEOUT_MS },
    async () => {
        const redis = new Redis(redisUrl!);
        const subscriber = redis.duplicate();
        const ownedKeys: string[] = [];
        try {
            assert.equal(
                await redis.dbsize(),
                0,
                'This test requires an isolated empty Redis database',
            );
            await subscriber.subscribe(RAW_CACHE_INVALIDATION_CHANNEL);
            const prefix = EXPORT_TO_STREAM_KEYS.PREFIX;
            const pendingJobs = 'bull:record-user-usage:wait';
            const queuedJob = 'bull:record-user-usage:job';
            const usageBuffer = prefix + INTERNAL_CACHE_KEYS.NODE_USER_USAGE(1n);
            const processingBuffer = usageBuffer + INTERNAL_CACHE_KEYS.PROCESSING_POSTFIX;
            const usageKeys = prefix + INTERNAL_CACHE_KEYS.NODE_USER_USAGE_KEYS;
            const oauthState = prefix + CACHE_KEYS.OAUTH2_STATE('pending-login');
            const cacheKeys = [
                CACHE_KEYS.SUBSCRIPTION_SETTINGS,
                CACHE_KEYS.REMNAWAVE_SETTINGS,
                CACHE_KEYS.RAW_INBOUND('inbound-uuid'),
                CACHE_KEYS.XRAY_JSON_TEMPLATE('template-uuid'),
                CACHE_KEYS.EXTERNAL_SQUAD_SETTINGS('squad-uuid'),
                ...Object.values(SUBSCRIPTION_TEMPLATE_TYPE).flatMap((type) => [
                    CACHE_KEYS.SUBSCRIPTION_TEMPLATE('template', type),
                    CACHE_KEYS.EXTERNAL_SQUAD_TEMPLATE_NAME('squad-uuid', type),
                ]),
            ].map((key) => prefix + key);
            ownedKeys.push(
                pendingJobs,
                queuedJob,
                usageBuffer,
                processingBuffer,
                usageKeys,
                oauthState,
                ...cacheKeys,
            );

            await redis.rpush(pendingJobs, 'job');
            await redis.hset(queuedJob, 'data', '{"userId":1}');
            await redis.hset(usageBuffer, '1', '1234');
            await redis.hset(processingBuffer, '1', '5678');
            await redis.sadd(usageKeys, '1');
            await redis.set(oauthState, 'pending-login-state');

            for (let start = 0; start < 2; start++) {
                for (const key of cacheKeys) await redis.set(key, '{"stale":true}');

                const invalidation = once(subscriber, 'message', {
                    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
                });
                await clearRedisCache(redis);
                assert.deepEqual(await invalidation, [RAW_CACHE_INVALIDATION_CHANNEL, '*']);

                assert.deepEqual(await redis.lrange(pendingJobs, 0, -1), ['job']);
                assert.deepEqual(await redis.hgetall(queuedJob), { data: '{"userId":1}' });
                assert.deepEqual(await redis.hgetall(usageBuffer), { '1': '1234' });
                assert.deepEqual(await redis.hgetall(processingBuffer), { '1': '5678' });
                assert.deepEqual(await redis.smembers(usageKeys), ['1']);
                assert.equal(await redis.get(oauthState), 'pending-login-state');
                assert.deepEqual(
                    await redis.mget(cacheKeys),
                    cacheKeys.map(() => null),
                );
            }
        } finally {
            try {
                if (ownedKeys.length > 0) await redis.del(...ownedKeys);
            } finally {
                redis.disconnect();
                subscriber.disconnect();
            }
        }
    },
);
