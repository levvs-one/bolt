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

const PIN_HEX = 'ab'.repeat(32);
const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const generator = new MihomoGeneratorService({
    getCachedTemplateByType: async () => ({}),
} as unknown as SubscriptionTemplateService);

async function generateConfig(
    protocol: 'vless' | 'trojan' | 'hysteria',
    pin: string | null,
    verifyPeerCertByName: string | null = null,
) {
    const host = new HostWithRawInbound({
        remark: protocol,
        address: 'vpn.example',
        port: 443,
        vlessRouteId: null,
        inboundTag: protocol,
        xrayJsonTemplate: null,
        excludeFromSubscriptionTypes: [],
        mapper: {},
        pinnedPeerCertSha256: pin,
        verifyPeerCertByName,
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
    });
    const hosts = await resolver.resolveProxyConfig({
        hosts: [host],
        user: {
            status: USERS_STATUS.ACTIVE,
            vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
            trojanPassword: 'test-password',
        } as UserEntity,
        subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
    });
    return generator.generateConfig(hosts);
}

for (const protocol of ['vless', 'trojan', 'hysteria'] as const) {
    test(`pins the full certificate for ${protocol} without disabling verification`, async () => {
        for (const pin of [
            PIN_HEX,
            PIN_HEX.toUpperCase().match(/../g)!.join(':'),
            `${PIN_HEX},${'cd'.repeat(32)}`,
        ]) {
            const config = load(await generateConfig(protocol, pin)) as {
                proxies: Record<string, unknown>[];
            };
            assert.equal(config.proxies.length, 1);
            assert.equal(config.proxies[0].fingerprint, PIN_HEX);
            assert.equal(config.proxies[0]['skip-cert-verify'], undefined);
            assert.equal(config.proxies[0]['client-fingerprint'], 'chrome');
        }
    });

    test(`retains normal certificate verification for ${protocol} without a pin`, async () => {
        const config = load(await generateConfig(protocol, null)) as {
            proxies: Record<string, unknown>[];
        };
        assert.equal(config.proxies.length, 1);
        assert.equal(config.proxies[0].fingerprint, undefined);
        assert.equal(config.proxies[0]['skip-cert-verify'], undefined);
    });

    test(`does not emit an unverified ${protocol} proxy for a malformed pin`, async () => {
        for (const pin of ['invalid', ' ', `,${PIN_HEX}`]) {
            assert.equal(await generateConfig(protocol, pin), '');
        }
    });

    test(`retains the configured ${protocol} certificate name without changing SNI`, async () => {
        for (const [names, expected] of [
            ['cert.example', 'cert.example'],
            ['cert.example,backup.example', 'cert.example'],
            ['  cert.example  , backup.example', 'cert.example'],
            ['', undefined],
            [null, undefined],
        ] as const) {
            const config = load(await generateConfig(protocol, null, names)) as {
                proxies: Record<string, unknown>[];
            };
            const proxy = config.proxies[0];
            assert.equal(proxy['name-cert-verify'], expected, String(names));
            assert.equal(proxy[protocol === 'vless' ? 'servername' : 'sni'], 'vpn.example');
            assert.equal(proxy['skip-cert-verify'], undefined);
            assert.equal(proxy.fingerprint, undefined);
        }
    });

    test(`does not silently discard an empty ${protocol} certificate verification name`, async () => {
        for (const names of [' ', ',cert.example']) {
            assert.equal(await generateConfig(protocol, null, names), '');
        }
    });
}
