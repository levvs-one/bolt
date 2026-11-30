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
const generator = new MihomoGeneratorService({
    getCachedTemplateByType: async () => ({
        'proxy-groups': [{ name: 'select', type: 'select' }],
    }),
} as unknown as SubscriptionTemplateService);

for (const isStash of [false, true]) {
    for (const mapped of [false, true]) {
        test(`${isStash ? 'Stash' : 'Mihomo'} ${mapped ? 'with' : 'without'} mapper handles KCP compatibility`, async () => {
            const hosts = await resolver.resolveProxyConfig({
                hosts: [
                    new HostWithRawInbound({
                        remark: 'KCP',
                        address: 'vpn.example',
                        port: 443,
                        vlessRouteId: null,
                        inboundTag: 'vless',
                        xrayJsonTemplate: null,
                        excludeFromSubscriptionTypes: [],
                        mapper: {
                            mihomo: mapped
                                ? [
                                      { op: 'set', to: 'network', value: 'mkcp' },
                                      {
                                          op: 'copy',
                                          from: '$host.transportOptions.clientMtu',
                                          to: 'mkcp-opts.mtu',
                                      },
                                  ]
                                : [],
                        },
                        rawInbound: {
                            tag: 'vless',
                            protocol: 'vless',
                            settings: { clients: [] },
                            streamSettings: { network: 'kcp', kcpSettings: { mtu: 1350 } },
                        },
                    }),
                ],
                user: {
                    status: USERS_STATUS.ACTIVE,
                    vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
                } as UserEntity,
                subscriptionSettings: new SubscriptionSettingsEntity({
                    isShowCustomRemarks: false,
                }),
            });
            assert.equal(hosts.length, 1);
            const config = load(await generator.generateConfig(hosts, isStash)) as {
                proxies: Record<string, unknown>[];
                'proxy-groups': { proxies: string[] }[];
            };
            if (!isStash && mapped) {
                assert.equal(config.proxies.length, 1);
                assert.equal(config.proxies[0].network, 'mkcp');
                assert.deepEqual(config.proxies[0]['mkcp-opts'], { mtu: 1350 });
                assert.deepEqual(config['proxy-groups'][0].proxies, ['KCP']);
            } else {
                assert.deepEqual(config.proxies, []);
                assert.deepEqual(config['proxy-groups'][0].proxies, []);
            }
        });
    }
}
