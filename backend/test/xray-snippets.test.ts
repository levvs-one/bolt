import type { RawCacheService } from '../src/common/raw-cache';
import type { ConfigProfileRepository } from '../src/modules/config-profiles/repositories/config-profile.repository';
import type { SumiNodeClientsService } from '../src/modules/sumi/sumi-node-clients.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { UsersRepository } from '../src/modules/users/repositories/users.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { QueryBus } from '@nestjs/cqrs';

import { ERRORS } from '../libs/contract/constants/errors';
import { XRayConfig } from '../src/common/helpers/xray-config/xray-config.validator';
import { ConfigProfileService } from '../src/modules/config-profiles/config-profile.service';
import { GetPreparedConfigWithUsersHandler } from '../src/modules/users/queries/get-prepared-config-with-users/get-prepared-config-with-users.handler';
import { GetPreparedConfigWithUsersQuery } from '../src/modules/users/queries/get-prepared-config-with-users/get-prepared-config-with-users.query';

const scenarios = [
    { name: 'root', extra: { snippets: ['missing'] } },
    { name: 'outbounds', extra: { outbounds: [{ snippet: 'missing' }] } },
    { name: 'routing rules', extra: { routing: { rules: [{ snippet: 'missing' }] } } },
    { name: 'routing balancers', extra: { routing: { balancers: [{ snippet: 'missing' }] } } },
];

function createConfig(extra: object) {
    return structuredClone({
        inbounds: [{ tag: 'vless-in', protocol: 'vless', settings: { clients: [] } }],
        outbounds: [{ tag: 'direct', protocol: 'freedom' }],
        ...extra,
    });
}

for (const scenario of scenarios) {
    test(`rejects an unknown snippet in ${scenario.name}`, () => {
        const config = new XRayConfig(createConfig(scenario.extra));

        assert.throws(() => config.replaceSnippets(new Map()), /missing/);
    });

    test(`does not return a computed profile with a missing snippet in ${scenario.name}`, async () => {
        const service = new ConfigProfileService(
            {
                getConfigProfileByUUID: async () => ({ config: createConfig(scenario.extra) }),
            } as unknown as ConfigProfileRepository,
            {} as NodesQueuesService,
            { execute: async () => ({ isOk: true, response: [] }) } as unknown as QueryBus,
            {} as RawCacheService,
        );

        const result = await service.getComputedConfigProfileByUUID('profile-uuid');

        assert.equal(result.isOk, false);
        assert.equal(result.code, ERRORS.GET_COMPUTED_CONFIG_PROFILE_BY_UUID_ERROR.code);
        assert.equal('response' in result, false);
    });

    test(`does not prepare a node config with a missing snippet in ${scenario.name}`, async () => {
        let queries = 0;
        const getUsersForConfigStream = mock.fn(() => []);
        const getSumiSettings = mock.fn(async () => ({ nodeDns: {}, entryTagPrefix: 'entry' }));
        const handler = new GetPreparedConfigWithUsersHandler(
            { getUsersForConfigStream } as unknown as UsersRepository,
            {
                execute: async () => ({
                    isOk: true,
                    response: queries++ === 0 ? { config: createConfig(scenario.extra) } : [],
                }),
            } as unknown as QueryBus,
            {} as SumiNodeClientsService,
            { get: getSumiSettings } as unknown as SumiSettingsService,
        );

        const result = await handler.execute(
            new GetPreparedConfigWithUsersQuery('profile-uuid', []),
        );

        assert.equal(result.isOk, false);
        assert.equal(result.code, ERRORS.INTERNAL_SERVER_ERROR.code);
        assert.equal('response' in result, false);
        assert.equal(getSumiSettings.mock.callCount(), 0);
        assert.equal(getUsersForConfigStream.mock.callCount(), 0);
    });
}

test('resolves known snippets in the root, outbounds, routing rules and balancers', () => {
    const config = new XRayConfig(
        createConfig({
            snippets: ['dns'],
            outbounds: [{ snippet: 'outbound' }],
            routing: {
                rules: [{ snippet: 'rules' }],
                balancers: [{ snippet: 'balancer' }],
            },
        }),
    );
    const dns = { servers: ['localhost'] };
    const outbound = { tag: 'direct', protocol: 'freedom' };
    const rules = [{ type: 'field', outboundTag: 'direct', network: 'tcp' }];
    const balancer = { tag: 'balance', selector: ['direct'] };

    config.replaceSnippets(
        new Map<string, unknown>([
            ['dns', [{ dns }]],
            ['outbound', [outbound]],
            ['rules', rules],
            ['balancer', balancer],
        ]),
    );

    const resolved = config.getConfig();
    assert.equal(resolved.snippets, undefined);
    assert.deepEqual(resolved.dns, dns);
    assert.deepEqual(resolved.outbounds, [outbound]);
    assert.deepEqual(resolved.routing?.rules, rules);
    assert.deepEqual(resolved.routing?.balancers, [balancer]);
});

test('preserves explicitly empty snippets and configurations without references', () => {
    for (const extra of [{}, { snippets: [] }, { routing: { rules: [{ snippet: 'empty' }] } }]) {
        const config = new XRayConfig(createConfig(extra));

        config.replaceSnippets(new Map([['empty', []]]));

        assert.equal(config.getConfig().snippets, undefined);
        assert.deepEqual(config.getConfig().outbounds, [{ tag: 'direct', protocol: 'freedom' }]);
        if (config.getConfig().routing) assert.deepEqual(config.getConfig().routing?.rules, []);
    }
});
