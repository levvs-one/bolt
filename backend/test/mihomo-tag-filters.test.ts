import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import { load } from 'js-yaml';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { USERS_STATUS } from '../libs/contract/constants';
import { HostWithRawInbound } from '../src/modules/hosts/entities/host-with-inbound-tag.entity';
import { SubscriptionSettingsEntity } from '../src/modules/subscription-settings/entities/subscription-settings.entity';
import { MihomoGeneratorService } from '../src/modules/subscription-template/generators/mihomo.generator.service';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const HOSTS = [
    { remark: 'Europe', tags: ['EU'] },
    { remark: 'America', tags: ['US'] },
    { remark: 'Blocked Europe', tags: ['EU', 'BLOCKED'] },
    { remark: 'Untagged', tags: [] },
    { remark: 'Numeric', tags: ['2024'] },
];
const ALL_NAMES = HOSTS.map(({ remark }) => remark);

interface RenderedConfig {
    proxies: { name: string }[];
    'proxy-groups': { name: string; proxies: string[]; remnawave?: unknown }[];
    'proxy-providers': Record<
        string,
        {
            payload?: { name: string }[];
            remnawave?: unknown;
            [key: string]: unknown;
        }
    >;
}

async function generateConfig(template: Record<string, unknown>, isStash: boolean, rename = false) {
    const hosts = await resolver.resolveProxyConfig({
        hosts: HOSTS.map(
            ({ remark, tags }) =>
                new HostWithRawInbound({
                    remark,
                    tags,
                    address: 'vpn.example',
                    port: 443,
                    vlessRouteId: null,
                    inboundTag: 'trojan',
                    xrayJsonTemplate: null,
                    excludeFromSubscriptionTypes: [],
                    mapper: rename
                        ? { mihomo: [{ op: 'set', to: 'name', value: `Mapped ${remark}` }] }
                        : {},
                    rawInbound: { tag: 'trojan', protocol: 'trojan', settings: { clients: [] } },
                }),
        ),
        user: { status: USERS_STATUS.ACTIVE, trojanPassword: 'test-password' } as UserEntity,
        subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
    });
    assert.equal(hosts.length, HOSTS.length);
    const original = structuredClone(template);
    const generator = new MihomoGeneratorService({
        getCachedTemplateByType: async () => template,
    } as unknown as SubscriptionTemplateService);
    const config = load(await generator.generateConfig(hosts, isStash)) as RenderedConfig;
    assert.deepEqual(template, original);
    assert.equal(config.proxies.length, HOSTS.length);
    return config;
}

for (const isStash of [false, true]) {
    const format = isStash ? 'Stash' : 'Mihomo';

    test(`${format} filters proxy groups by tags before random selection and shuffle`, async () => {
        const directives = [
            { 'include-tags': ' eu ', 'exclude-tags': [' blocked '] },
            { 'include-tags': ['EU', 'us'], 'exclude-tags': 'BLOCKED' },
            { 'exclude-tags': 'BLOCKED' },
            { 'include-tags': 'MISSING' },
            { 'include-proxies': false, 'include-tags': 'EU' },
            { 'include-tags': 'eu', 'exclude-tags': 'blocked', 'select-random-proxy': true },
            {
                'include-tags': ['EU', 'US'],
                'exclude-tags': 'blocked',
                'shuffle-proxies-order': true,
            },
        ];
        const config = await generateConfig(
            {
                'proxy-groups': directives.map((remnawave, index) => ({
                    name: `Group ${index}`,
                    type: 'select',
                    proxies: ['DIRECT'],
                    remnawave,
                })),
            },
            isStash,
        );
        const expectedNames = [
            ['Europe'],
            ['Europe', 'America'],
            ['Europe', 'America', 'Untagged', 'Numeric'],
            [],
            [],
            ['Europe'],
            ['Europe', 'America'],
        ];
        config['proxy-groups'].forEach((group, index) => {
            assert.equal(group.proxies[0], 'DIRECT');
            assert.deepEqual(new Set(group.proxies.slice(1)), new Set(expectedNames[index]));
            assert.equal(group.remnawave, undefined);
        });
    });

    test(`${format} filters inline proxy providers and preserves unrelated providers`, async () => {
        const remote = { type: 'http', url: 'https://provider.example/subscription' };
        const config = await generateConfig(
            {
                'proxy-providers': {
                    europe: {
                        type: 'inline',
                        remnawave: {
                            'include-proxies': true,
                            'include-tags': 'eu',
                            'exclude-tags': 'blocked',
                        },
                    },
                    numeric: {
                        type: 'inline',
                        remnawave: { 'include-proxies': true, 'include-tags': [null, 2024, ''] },
                    },
                    missing: {
                        type: 'inline',
                        remnawave: { 'include-proxies': true, 'include-tags': 'MISSING' },
                    },
                    disabled: {
                        type: 'inline',
                        payload: [{ name: 'Static' }],
                        remnawave: { 'include-proxies': false },
                    },
                    remote,
                },
            },
            isStash,
        );
        const providers = config['proxy-providers'];
        assert.deepEqual(
            providers.europe.payload?.map(({ name }) => name),
            ['Europe'],
        );
        assert.deepEqual(
            providers.numeric.payload?.map(({ name }) => name),
            ['Numeric'],
        );
        assert.deepEqual(providers.missing.payload, []);
        assert.deepEqual(providers.disabled.payload, [{ name: 'Static' }]);
        assert.deepEqual(providers.remote, remote);
        for (const provider of Object.values(providers))
            assert.equal(provider.remnawave, undefined);
    });

    test(`${format} preserves output when tag directives are absent or empty`, async () => {
        const directives = [
            undefined,
            {},
            { 'include-tags': [], 'exclude-tags': null },
            { 'include-tags': [null, '', ' '], 'exclude-tags': '' },
        ];
        const config = await generateConfig(
            {
                'proxy-groups': directives.map((remnawave, index) => ({
                    name: `Group ${index}`,
                    type: 'select',
                    remnawave,
                })),
                'proxy-providers': {
                    all: { type: 'inline', remnawave: { 'include-proxies': true } },
                },
            },
            isStash,
        );
        for (const group of config['proxy-groups']) assert.deepEqual(group.proxies, ALL_NAMES);
        assert.deepEqual(
            config['proxy-providers'].all.payload?.map(({ name }) => name),
            ALL_NAMES,
        );
    });

    test(`${format} references the final mapped proxy name in groups`, async () => {
        const config = await generateConfig(
            {
                'proxy-groups': [{ name: 'select', type: 'select' }],
            },
            isStash,
            true,
        );
        assert.deepEqual(
            config['proxy-groups'][0].proxies,
            config.proxies.map(({ name }) => name),
        );
    });
}
