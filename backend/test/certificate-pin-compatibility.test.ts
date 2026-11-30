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
import { ClashGeneratorService } from '../src/modules/subscription-template/generators/clash.generator.service';
import { SingBoxGeneratorService } from '../src/modules/subscription-template/generators/singbox.generator.service';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const PIN_HEX = 'ab'.repeat(32);
const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const templateService = {
    getCachedTemplateByType: async (type: string) =>
        type === 'SINGBOX'
            ? { outbounds: [{ type: 'selector', tag: 'select' }] }
            : { 'proxy-groups': [{ name: 'select', type: 'select' }] },
} as SubscriptionTemplateService;

async function resolveHosts(protocol: 'vless' | 'trojan' | 'hysteria') {
    return resolver.resolveProxyConfig({
        hosts: [null, PIN_HEX, 'invalid'].map(
            (pin, index) =>
                new HostWithRawInbound({
                    remark: `host-${index}`,
                    address: 'vpn.example',
                    port: 443,
                    vlessRouteId: null,
                    inboundTag: protocol,
                    xrayJsonTemplate: null,
                    excludeFromSubscriptionTypes: [],
                    mapper: {},
                    pinnedPeerCertSha256: pin,
                    rawInbound: {
                        tag: protocol,
                        protocol,
                        settings: { clients: [], version: 2 },
                        streamSettings: {
                            network: protocol === 'hysteria' ? 'hysteria' : 'tcp',
                            security: 'tls',
                            tlsSettings: { serverName: 'vpn.example' },
                            hysteriaSettings: { version: 2, auth: 'test-auth' },
                        },
                    },
                }),
        ),
        user: {
            status: USERS_STATUS.ACTIVE,
            vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
            trojanPassword: 'test-password',
        } as UserEntity,
        subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
    });
}

for (const protocol of ['vless', 'trojan', 'hysteria'] as const) {
    test(`sing-box 1.13 excludes unsupported ${protocol} certificate pins from outbounds and selectors`, async () => {
        const hosts = await resolveHosts(protocol);
        assert.equal(hosts.length, 3);
        const generator = new SingBoxGeneratorService(templateService);
        const config = JSON.parse(await generator.generateConfig(hosts));

        assert.deepEqual(
            config.outbounds.map((outbound: { tag: string }) => outbound.tag),
            ['select', 'host-0'],
        );
        assert.deepEqual(config.outbounds[0].outbounds, ['host-0']);
        assert.equal(config.outbounds[1].tls.insecure, undefined);
        assert.equal(config.outbounds[1].tls.server_name, 'vpn.example');

        const pinnedOnly = JSON.parse(await generator.generateConfig(hosts.slice(1)));
        assert.deepEqual(pinnedOnly.outbounds, [
            { type: 'selector', tag: 'select', outbounds: [] },
        ]);
    });
}

test('legacy Clash excludes unsupported certificate pins from proxies and groups', async () => {
    const hosts = await resolveHosts('trojan');
    assert.equal(hosts.length, 3);
    const generator = new ClashGeneratorService(templateService);
    const config = load(await generator.generateConfig(hosts)) as {
        proxies: Record<string, unknown>[];
        'proxy-groups': { proxies: string[] }[];
    };

    assert.deepEqual(
        config.proxies.map((proxy) => proxy.name),
        ['host-0'],
    );
    assert.deepEqual(config['proxy-groups'][0].proxies, ['host-0']);
    assert.equal(config.proxies[0]['skip-cert-verify'], undefined);
    assert.equal(config.proxies[0].sni, 'vpn.example');

    const pinnedOnly = load(await generator.generateConfig(hosts.slice(1))) as typeof config;
    assert.deepEqual(pinnedOnly.proxies, []);
    assert.deepEqual(pinnedOnly['proxy-groups'][0].proxies, []);
});
