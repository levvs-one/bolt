import type Redis from 'ioredis';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryCacheService } from '../src/common/raw-cache/memory-cache.service';
import { RawCacheService } from '../src/common/raw-cache/raw-cache.service';

test('batch cache deletion invalidates local entries and publishes every key', async () => {
    const stored = new Map([
        ['inbound:first', '{"port":443}'],
        ['inbound:second', '{"port":8443}'],
        ['inbound:keep', '{"port":8080}'],
    ]);
    const deleted: string[][] = [];
    const published: string[] = [];
    const redis = {
        get: async (key: string) => stored.get(key) ?? null,
        del: async (...keys: string[]) => {
            deleted.push(keys);
            keys.forEach((key) => stored.delete(key));
            return keys.length;
        },
        publish: async (_channel: string, key: string) => {
            published.push(key);
            return 1;
        },
    } as unknown as Redis;
    const memoryCache = new MemoryCacheService(redis);
    const cache = new RawCacheService(redis, memoryCache);
    for (const key of stored.keys()) await cache.get(key, true);

    await cache.delMany(['inbound:first', 'inbound:second']);

    assert.equal(await cache.get('inbound:first', true), null);
    assert.equal(await cache.get('inbound:second', true), null);
    assert.deepEqual(await cache.get('inbound:keep', true), { port: 8080 });
    assert.deepEqual(deleted, [['inbound:first', 'inbound:second']]);
    assert.deepEqual(published.sort(), ['inbound:first', 'inbound:second']);

    await cache.delMany([]);
    assert.equal(deleted.length, 1);
    assert.equal(published.length, 2);
});
