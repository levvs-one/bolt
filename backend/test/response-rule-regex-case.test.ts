import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';

import { ResponseRulesConfigSchema } from '../libs/contract/models';
import { configSchema } from '../src/common/config/app-config/config.schema';
import { TypedConfigService } from '../src/common/config/app-config/typed-config.service';
import { ResponseRulesMatcherService } from '../src/modules/subscription-response-rules/services/response-rules-matcher.service';

const cases = [
    { operator: 'REGEX', value: '^\\S+$', header: 'Client/1', expected: true },
    { operator: 'REGEX', value: '^\\D+$', header: 'Client', expected: true },
    { operator: 'REGEX', value: '^\\W+$', header: '!!!', expected: true },
    { operator: 'REGEX', value: '^\\B', header: 'Client', expected: false },
    { operator: 'REGEX', value: '^A\\S+Z$', header: 'abcz', expected: true },
    { operator: 'REGEX', value: '^(?=.{4}$)\\S+$', header: 'AbcD', expected: true },
    { operator: 'NOT_REGEX', value: '^\\S+$', header: 'Client/1', expected: false },
    { operator: 'NOT_REGEX', value: '^\\D+$', header: '123', expected: true },
    { operator: 'REGEX', value: '^Client$', header: 'cLiEnT', expected: true },
    { operator: 'REGEX', value: '^Client$', header: 'client', sensitive: true, expected: false },
    { operator: 'REGEX', value: '^Client$', header: 'Client', sensitive: true, expected: true },
    { operator: 'REGEX', value: '^\\S+$', header: ['Client', 'Second'], expected: true },
    { operator: 'REGEX', value: '[', header: 'Client', expected: false },
    { operator: 'NOT_REGEX', value: '[', header: 'Client', expected: false },
    { operator: 'EQUALS', value: 'CLIENT', header: 'client', expected: true },
    { operator: 'NOT_EQUALS', value: 'OTHER', header: 'client', expected: true },
    { operator: 'CONTAINS', value: 'LIENT', header: 'Client/1', expected: true },
    { operator: 'NOT_CONTAINS', value: 'OTHER', header: 'Client/1', expected: true },
    { operator: 'STARTS_WITH', value: 'CLIENT', header: 'client/1', expected: true },
    { operator: 'NOT_STARTS_WITH', value: 'OTHER', header: 'client/1', expected: true },
    { operator: 'ENDS_WITH', value: 'CLIENT', header: 'x-client', expected: true },
    { operator: 'NOT_ENDS_WITH', value: 'OTHER', header: 'x-client', expected: true },
];

for (const scenario of cases) {
    test(`${scenario.operator} ${JSON.stringify(scenario.value)} selects the correct subscription rule`, (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        const config = ResponseRulesConfigSchema.parse({
            version: '1',
            rules: [
                {
                    name: 'candidate',
                    enabled: true,
                    operator: 'AND',
                    conditions: [
                        {
                            headerName: 'User-Agent',
                            operator: scenario.operator,
                            value: scenario.value,
                            caseSensitive: scenario.sensitive ?? false,
                        },
                    ],
                    responseType: 'MIHOMO',
                    responseModifications: {},
                },
                {
                    name: 'fallback',
                    enabled: true,
                    operator: 'AND',
                    conditions: [],
                    responseType: 'BLOCK',
                    responseModifications: {},
                },
            ],
        });
        const result = new ResponseRulesMatcherService({
            getOrThrow: () => configSchema.shape.SUBSCRIPTION_RESPONSE_RULES_TIMEOUT_MS.parse(undefined),
        } as unknown as TypedConfigService).matchRules(
            config,
            { 'user-agent': scenario.header },
            undefined,
        );
        assert.equal(result.matchedRule?.name, scenario.expected ? 'candidate' : 'fallback');
        assert.equal(result.responseType, scenario.expected ? 'MIHOMO' : 'BLOCK');
    });
}
