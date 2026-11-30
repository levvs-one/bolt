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
    getCachedTemplateByType: async () => ({
        outbounds: [
            { type: 'selector', tag: 'select' },
            { type: 'urltest', tag: 'automatic' },
        ],
    }),
} as unknown as SubscriptionTemplateService);

for (const source of ['inbound', 'host'] as const) {
    test(`sing-box 1.13 excludes Gecko from ${source} masks without changing plain Salamander`, async () => {
        const hosts = await resolver.resolveProxyConfig({
            hosts: [undefined, '', 0, '0', '512-1200', 512, '512'].map((packetSize, index) => {
                const finalMask = {
                    udp: [
                        {
                            type: 'salamander',
                            settings: {
                                password: 'test-obfs-password',
                                ...(packetSize !== undefined && { packetSize }),
                            },
                        },
                    ],
                };
                return new HostWithRawInbound({
                    remark: `host-${index}`,
                    address: 'vpn.example',
                    port: 443,
                    vlessRouteId: null,
                    inboundTag: 'hysteria',
                    xrayJsonTemplate: null,
                    excludeFromSubscriptionTypes: [],
                    mapper: {},
                    ...(source === 'host' && { finalMask }),
                    rawInbound: {
                        tag: 'hysteria',
                        protocol: 'hysteria',
                        settings: { version: 2 },
                        streamSettings: {
                            network: 'hysteria',
                            security: 'tls',
                            tlsSettings: { serverName: 'vpn.example' },
                            hysteriaSettings: { version: 2, auth: 'test-auth' },
                            ...(source === 'inbound' && { finalmask: finalMask }),
                        },
                    },
                });
            }),
            user: { status: 'ACTIVE' } as UserEntity,
            subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
        });
        assert.equal(hosts.length, 7);
        const config = JSON.parse(await generator.generateConfig(hosts));
        const tags = ['host-0', 'host-1', 'host-2', 'host-3'];
        assert.deepEqual(
            config.outbounds.map(({ tag }: { tag: string }) => tag),
            ['select', 'automatic', ...tags],
        );
        assert.deepEqual(config.outbounds[0].outbounds, ['automatic', ...tags]);
        assert.deepEqual(config.outbounds[1].outbounds, tags);
        for (const outbound of config.outbounds.slice(2)) {
            assert.deepEqual(outbound.obfs, { type: 'salamander', password: 'test-obfs-password' });
            assert.equal(outbound.tls.insecure, undefined);
        }
    });
}
