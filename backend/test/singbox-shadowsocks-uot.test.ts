import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HostWithRawInbound } from '../src/modules/hosts/entities/host-with-inbound-tag.entity';
import { SubscriptionSettingsEntity } from '../src/modules/subscription-settings/entities/subscription-settings.entity';
import { SingBoxGeneratorService } from '../src/modules/subscription-template/generators/singbox.generator.service';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const generator = new SingBoxGeneratorService({
    getCachedTemplateByType: async () => ({ outbounds: [] }),
} as unknown as SubscriptionTemplateService);

for (const version of [null, 1, 2]) {
    test(`sing-box Shadowsocks ${version === null ? 'without UOT' : `UOT v${version}`} preserves both destination networks`, async () => {
        const host = new HostWithRawInbound({
            remark: 'Shadowsocks',
            address: 'vpn.example',
            port: 443,
            vlessRouteId: null,
            inboundTag: 'shadowsocks',
            xrayJsonTemplate: null,
            excludeFromSubscriptionTypes: [],
            mapper: {},
            muxParams: { smux: { enabled: true, protocol: 'h2mux' } },
            rawInbound: {
                tag: 'shadowsocks',
                protocol: 'shadowsocks',
                settings: {
                    method: 'chacha20-ietf-poly1305',
                    uot: version !== null,
                    uotVersion: version ?? 1,
                },
                streamSettings: { network: 'tcp' },
            },
        });
        const hosts = await resolver.resolveProxyConfig({
            hosts: [host],
            user: { status: 'ACTIVE', ssPassword: 'test-password' } as UserEntity,
            subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
        });
        assert.equal(hosts.length, 1);
        const config = JSON.parse(await generator.generateConfig(hosts));
        assert.equal(config.outbounds.length, 1);
        const outbound = config.outbounds[0];
        assert.equal(outbound.type, 'shadowsocks');
        assert.equal(outbound.network, undefined);
        assert.equal(outbound.method, 'chacha20-ietf-poly1305');
        assert.equal(outbound.password, 'test-password');
        if (version === null) {
            assert.equal(outbound.udp_over_tcp, undefined);
            assert.deepEqual(outbound.multiplex, { enabled: true, protocol: 'h2mux' });
        } else {
            assert.deepEqual(outbound.udp_over_tcp, {
                enabled: true,
                ...(version === 1 && { version: 1 }),
            });
            assert.equal(outbound.multiplex, undefined);
        }
    });
}
