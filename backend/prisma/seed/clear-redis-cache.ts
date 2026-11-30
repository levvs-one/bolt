import type Redis from 'ioredis';

import {
    CACHE_KEYS,
    EXPORT_TO_STREAM_KEYS,
    RAW_CACHE_INVALIDATION_CHANNEL,
    SUBSCRIPTION_TEMPLATE_TYPE,
} from '@libs/contracts/constants';

const CACHE_SCAN_COUNT = 1_000;
const CACHE_PATTERNS = [
    CACHE_KEYS.SUBSCRIPTION_SETTINGS,
    CACHE_KEYS.REMNAWAVE_SETTINGS,
    CACHE_KEYS.RAW_INBOUND('*'),
    CACHE_KEYS.XRAY_JSON_TEMPLATE('*'),
    CACHE_KEYS.EXTERNAL_SQUAD_SETTINGS('*'),
    ...Object.values(SUBSCRIPTION_TEMPLATE_TYPE).flatMap((type) => [
        CACHE_KEYS.SUBSCRIPTION_TEMPLATE('*', type),
        CACHE_KEYS.EXTERNAL_SQUAD_TEMPLATE_NAME('*', type),
    ]),
];

export async function clearRedisCache(redis: Redis): Promise<void> {
    for (const pattern of CACHE_PATTERNS) {
        const stream = redis.scanStream({
            match: `${EXPORT_TO_STREAM_KEYS.PREFIX}${pattern}`,
            count: CACHE_SCAN_COUNT,
        });
        for await (const keys of stream) {
            if (keys.length > 0) await redis.del(...keys);
        }
    }
    await redis.publish(RAW_CACHE_INVALIDATION_CHANNEL, '*');
}
