import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { USERS_STATUS } from '../libs/contract/constants';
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

for (const protocol of ['vless', 'trojan', 'hysteria'] as const) {
    test(`sing-box preserves the blank SNI override for ${protocol} without disabling verification`, async () => {
        for (const keepSniBlank of [true, false]) {
            const host = new HostWithRawInbound({
                remark: protocol,
                address: 'vpn.example',
                port: 443,
                sni: 'override.example',
                keepSniBlank,
                vlessRouteId: null,
                inboundTag: protocol,
                xrayJsonTemplate: null,
                excludeFromSubscriptionTypes: [],
                mapper: {},
                rawInbound: {
                    tag: protocol,
                    protocol,
                    settings: { clients: [], version: 2 },
                    streamSettings: {
                        network: protocol === 'hysteria' ? 'hysteria' : 'tcp',
                        security: 'tls',
                        tlsSettings: { serverName: 'inbound.example' },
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
                subscriptionSettings: new SubscriptionSettingsEntity({
                    isShowCustomRemarks: false,
                }),
            });
            assert.equal(hosts.length, 1);
            const config = JSON.parse(await generator.generateConfig(hosts));
            assert.equal(config.outbounds.length, 1);
            const { tls } = config.outbounds[0];
            assert.equal(tls.enabled, true);
            assert.equal(tls.insecure, undefined);
            assert.equal(tls.disable_sni, keepSniBlank ? true : undefined);
            assert.equal(tls.server_name, keepSniBlank ? undefined : 'override.example');
        }
    });
}
