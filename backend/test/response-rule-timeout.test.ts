import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';

import { ResponseRulesConfigSchema } from '../libs/contract/models';
import { configSchema } from '../src/common/config/app-config/config.schema';
import { TypedConfigService } from '../src/common/config/app-config/typed-config.service';
import { ResponseRulesMatcherService } from '../src/modules/subscription-response-rules/services/response-rules-matcher.service';

const MATCH_TIMEOUT_MS = 25;
const CHILD_TIMEOUT_MS = 5_000;
const ATTACK_HEADER_LENGTH = 10_000;
const childOperator = process.env.BOLT_RESPONSE_RULE_TIMEOUT_OPERATOR;

if (childOperator) {
    Logger.overrideLogger(false);
    const matcher = new ResponseRulesMatcherService({
        getOrThrow: () => MATCH_TIMEOUT_MS,
    } as unknown as TypedConfigService);
    const rules = ResponseRulesConfigSchema.parse({
        version: '1',
        rules: [
            {
                name: 'deny',
                enabled: true,
                operator: 'AND',
                conditions: [
                    {
                        headerName: 'User-Agent',
                        operator: childOperator,
                        value: '^(a+)+$',
                        caseSensitive: true,
                    },
                ],
                responseType: 'BLOCK',
                responseModifications: {},
            },
            {
                name: 'fallback',
                enabled: true,
                operator: 'AND',
                conditions: [],
                responseType: 'MIHOMO',
                responseModifications: {},
            },
        ],
    });

    assert.deepEqual(
        matcher.matchRules(rules, { 'user-agent': 'a'.repeat(ATTACK_HEADER_LENGTH) + '!' }, undefined),
        { matched: false },
    );
    assert.equal(
        matcher.matchRules(rules, { 'user-agent': 'client' }, undefined).responseType,
        childOperator === 'REGEX' ? 'MIHOMO' : 'BLOCK',
        'a timed-out match must not prevent subsequent requests from matching',
    );
} else {
    for (const operator of ['REGEX', 'NOT_REGEX']) {
        test(`${operator} cannot block the process or reach a permissive fallback on timeout`, () => {
            const child = spawnSync(process.execPath, [__filename], {
                env: { ...process.env, BOLT_RESPONSE_RULE_TIMEOUT_OPERATOR: operator },
                encoding: 'utf8',
                timeout: CHILD_TIMEOUT_MS,
                windowsHide: true,
            });
            assert.equal(child.status, 0, child.error?.message ?? child.stderr);
        });
    }

    test('the response rule deadline defaults and environment values are validated at startup', () => {
        const schema = configSchema.shape.SUBSCRIPTION_RESPONSE_RULES_TIMEOUT_MS;
        assert.equal(schema.parse(undefined), 50);
        assert.equal(schema.parse('100'), 100);
        for (const value of ['0', '-1', '1.5', '50ms', 'Infinity', '', '4294967296']) {
            assert.equal(schema.safeParse(value).success, false, value);
        }
    });
}
