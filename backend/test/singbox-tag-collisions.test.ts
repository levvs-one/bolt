import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HostWithRawInbound } from '../src/modules/hosts/entities/host-with-inbound-tag.entity';
import { SubscriptionSettingsEntity } from '../src/modules/subscription-settings/entities/subscription-settings.entity';
import { DEFAULT_TEMPLATE_SINGBOX } from '../src/modules/subscription-template/constants/default-templates';
import { SingBoxGeneratorService } from '../src/modules/subscription-template/generators/singbox.generator.service';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);

async function generate(names: string[], template: Record<string, unknown>, mappedTag?: string) {
    const source = structuredClone(template);
    const hosts = await resolver.resolveProxyConfig({
        hosts: names.map(
            (remark) =>
                new HostWithRawInbound({
                    remark,
                    address: 'vpn.example',
                    port: 443,
                    vlessRouteId: null,
                    inboundTag: 'vless',
                    xrayJsonTemplate: null,
                    excludeFromSubscriptionTypes: [],
                    mapper: mappedTag
                        ? { singbox: [{ op: 'set', to: 'tag', value: mappedTag }] }
                        : {},
                    rawInbound: {
                        tag: 'vless',
                        protocol: 'vless',
                        settings: { clients: [] },
                    },
                }),
        ),
        user: {
            status: 'ACTIVE',
            vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
        } as UserEntity,
        subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
    });
    const generator = new SingBoxGeneratorService({
        getCachedTemplateByType: async () => template,
    } as unknown as SubscriptionTemplateService);
    const serialized = await generator.generateConfig(hosts);
    assert.equal(await generator.generateConfig(hosts), serialized);
    assert.deepEqual(template, source);
    return JSON.parse(serialized);
}

test('sing-box reserves the default direct and selector tags before adding user hosts', async () => {
    const selectorTag = DEFAULT_TEMPLATE_SINGBOX.outbounds[0].tag;
    const config = await generate(
        ['direct', selectorTag],
        structuredClone(DEFAULT_TEMPLATE_SINGBOX),
    );
    const tags = config.outbounds.map(({ tag }: { tag: string }) => tag);
    assert.equal(new Set(tags).size, tags.length);
    assert.equal(config.outbounds[0].tag, selectorTag);
    assert.equal(config.outbounds[1].tag, 'direct');
    assert.deepEqual(config.outbounds[0].outbounds, tags.slice(2));
    assert.equal(config.experimental.clash_api.external_ui_download_detour, 'direct');
});

test('sing-box reserves endpoint tags and keeps selectors and urltests linked to unique host tags', async () => {
    const template = {
        outbounds: [
            { type: 'selector', tag: 'select' },
            { type: 'urltest', tag: 'automatic' },
            { type: 'direct', tag: 'direct' },
            { type: 'direct', tag: 'direct ^~2~^' },
        ],
        endpoints: [{ type: 'wireguard', tag: 'edge' }],
        route: { final: 'select' },
    };
    const names = ['select', 'automatic', 'direct', 'direct ^~2~^', 'edge', 'ordinary'];
    const config = await generate(names, template);
    const tags = [...config.outbounds, ...config.endpoints].map(({ tag }: { tag: string }) => tag);
    assert.equal(new Set(tags).size, tags.length);
    const hostTags = config.outbounds
        .slice(template.outbounds.length)
        .map((host: { tag: string }) => host.tag);
    assert.equal(hostTags.length, names.length);
    assert.equal(hostTags.at(-1), 'ordinary');
    assert.equal(config.route.final, 'select');
    assert.deepEqual(config.outbounds[0].outbounds, ['automatic', ...hostTags]);
    assert.deepEqual(config.outbounds[1].outbounds, hostTags);
    for (const group of config.outbounds.slice(0, 2)) {
        assert.equal(group.outbounds.includes(group.tag), false);
    }
});

test('sing-box resolves tag collisions introduced by the host mapper', async () => {
    const config = await generate(
        ['first', 'second'],
        {
            outbounds: [
                { type: 'selector', tag: 'select' },
                { type: 'direct', tag: 'direct' },
            ],
        },
        'direct',
    );
    const tags = config.outbounds.map(({ tag }: { tag: string }) => tag);
    assert.equal(new Set(tags).size, tags.length);
    assert.deepEqual(config.outbounds[0].outbounds, tags.slice(2));
});

test('sing-box reserves later host tags before assigning collision suffixes', async () => {
    const config = await generate(['direct', 'direct ^~2~^', 'direct ^~3~^'], {
        outbounds: [{ type: 'direct', tag: 'direct' }],
    });
    assert.deepEqual(
        config.outbounds.map(({ tag }: { tag: string }) => tag),
        ['direct', 'direct ^~4~^', 'direct ^~2~^', 'direct ^~3~^'],
    );
});

test('sing-box preserves noncolliding host tags and manually configured group members', async () => {
    const config = await generate(['ordinary'], {
        outbounds: [
            { type: 'selector', tag: 'select' },
            { type: 'urltest', tag: 'automatic' },
            {
                type: 'selector',
                tag: 'manual',
                outbounds: ['direct'],
                remnawave: { includeProxies: false },
            },
            { type: 'direct', tag: 'direct' },
        ],
    });
    assert.equal(config.outbounds.at(-1).tag, 'ordinary');
    assert.deepEqual(config.outbounds[2], {
        type: 'selector',
        tag: 'manual',
        outbounds: ['direct'],
    });
    assert.deepEqual(config.outbounds[0].outbounds, ['automatic', 'ordinary']);
    assert.deepEqual(config.outbounds[1].outbounds, ['ordinary']);
});
