import assert from 'node:assert/strict';
import { test } from 'node:test';

import { configSchema } from '../src/common/config/app-config/config.schema';

const environment = {
    DATABASE_URL: 'postgresql://test:test@localhost/test',
    APP_SECRET: 'syntheticAppSecretForTests',
    FRONT_END_DOMAIN: '*',
    METRICS_USER: 'metrics',
    METRICS_PASS: 'syntheticMetricsPassword',
    SUB_PUBLIC_DOMAIN: 'sub.example.test',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
};

for (const [field, values] of [
    ['JWT_AUTH_LIFETIME', ['NaN', 'Infinity', '12hours', '12.5', '11', '169']],
    ['SHORT_UUID_LENGTH', ['16suffix', '16.5', '15', '65']],
    ['REDIS_DB', ['1suffix', '1.5', '0x1', '1e1', '-1', '16']],
    ['EXPORT_TO_STREAM_MAXLEN', ['3000suffix', '3000.5', '3e3', '9007199254740992', '0']],
    ['USER_USAGE_IGNORE_BELOW_BYTES', ['invalid', '1.5', '-1', '0x10', '1048577']],
] as const) {
    test(`${field} rejects malformed integers at startup without throwing outside Zod`, () => {
        for (const value of values) {
            let result: ReturnType<typeof configSchema.safeParse> | undefined;
            assert.doesNotThrow(() => {
                result = configSchema.safeParse({ ...environment, [field]: value });
            }, value);
            assert.ok(result);
            assert.equal(result.success, false, value);
            if (!result.success)
                assert.ok(result.error.issues.some((issue) => issue.path[0] === field));
        }
    });
}

test('numeric configuration keeps defaults and valid boundary values', () => {
    const defaults = configSchema.parse(environment);
    assert.equal(defaults.JWT_AUTH_LIFETIME, 12);
    assert.equal(defaults.SHORT_UUID_LENGTH, 16);
    assert.equal(defaults.REDIS_DB, 1);
    assert.equal(defaults.EXPORT_TO_STREAM_MAXLEN, 3000);
    assert.equal(defaults.USER_USAGE_IGNORE_BELOW_BYTES, 0n);

    const configured = configSchema.parse({
        ...environment,
        JWT_AUTH_LIFETIME: '168',
        SHORT_UUID_LENGTH: '64',
        REDIS_DB: '15',
        EXPORT_TO_STREAM_MAXLEN: '9007199254740991',
        USER_USAGE_IGNORE_BELOW_BYTES: '1048576',
    });
    assert.equal(configured.JWT_AUTH_LIFETIME, 168);
    assert.equal(configured.SHORT_UUID_LENGTH, 64);
    assert.equal(configured.REDIS_DB, 15);
    assert.equal(configured.EXPORT_TO_STREAM_MAXLEN, Number.MAX_SAFE_INTEGER);
    assert.equal(configured.USER_USAGE_IGNORE_BELOW_BYTES, 1_048_576n);
});
