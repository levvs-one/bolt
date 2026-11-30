import assert from 'node:assert/strict';
import { test } from 'node:test';

import { configSchema } from '../src/common/config/app-config/config.schema';

test('subscription APP_PORT rejects partial, fractional and out-of-range ports', () => {
    const schema = configSchema.shape.APP_PORT;
    for (const port of ['3010suffix', '3010.5', '0', '-1', '65536', 'NaN', '0xBC2']) {
        assert.equal(schema.safeParse(port).success, false, port);
    }
    for (const port of ['1', '3010', '65535', ' 3010 ']) {
        assert.equal(schema.parse(port), Number(port));
    }
    assert.equal(schema.parse(undefined), 3010);
});
