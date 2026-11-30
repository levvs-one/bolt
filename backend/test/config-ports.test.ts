import assert from 'node:assert/strict';
import { test } from 'node:test';

import { configSchema } from '../src/common/config/app-config/config.schema';

for (const name of ['APP_PORT', 'METRICS_PORT', 'REDIS_PORT'] as const) {
    test(`${name} rejects partial, fractional and out-of-range TCP ports`, () => {
        const schema = configSchema.shape[name];
        for (const port of ['3000suffix', '3000.5', '0', '-1', '65536', 'NaN', '0xBB8']) {
            assert.equal(schema.safeParse(port).success, false, port);
        }
        for (const port of ['1', '3000', '65535', ' 3000 ']) {
            assert.equal(schema.parse(port), Number(port));
        }
    });
}

test('port defaults and the optional Redis socket configuration remain valid', () => {
    assert.equal(configSchema.shape.APP_PORT.parse(undefined), 3000);
    assert.equal(configSchema.shape.METRICS_PORT.parse(undefined), 3001);
    assert.equal(configSchema.shape.REDIS_PORT.parse(undefined), undefined);
    assert.equal(configSchema.shape.REDIS_PORT.parse(''), undefined);
});
