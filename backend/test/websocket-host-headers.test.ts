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
import { SingBoxGeneratorService } from '../src/modules/subscription-template/generators/singbox.generator.service';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const templateService = {
    getCachedTemplateByType: async () => ({ outbounds: [] }),
} as unknown as SubscriptionTemplateService;

for (const format of ['singbox', 'mihomo', 'stash'] as const) {
    for (const transport of ['ws', 'httpupgrade'] as const) {
        test(`${format} ${transport} retains Host headers and gives explicit host overrides priority`, async () => {
            for (const headerName of ['Host', 'host', 'hOsT']) {
                for (const override of [null, 'override.example']) {
                    const host = new HostWithRawInbound({
                        remark: 'WebSocket',
                        address: 'vpn.example',
                        port: 443,
                        host: override,
                        vlessRouteId: null,
                        inboundTag: 'trojan',
                        xrayJsonTemplate: null,
                        excludeFromSubscriptionTypes: [],
                        mapper: {},
                        rawInbound: {
                            tag: 'trojan',
                            protocol: 'trojan',
                            settings: { clients: [] },
                            streamSettings: {
                                network: transport,
                                [`${transport}Settings`]: {
                                    path: '/ws',
                                    headers: {
                                        [headerName]: 'header.example',
                                        'X-Custom': 'retained',
                                    },
                                },
                            },
                        },
                    });
                    const hosts = await resolver.resolveProxyConfig({
                        hosts: [host],
                        user: {
                            status: USERS_STATUS.ACTIVE,
                            trojanPassword: 'test-password',
                        } as UserEntity,
                        subscriptionSettings: new SubscriptionSettingsEntity({
                            isShowCustomRemarks: false,
                        }),
                    });
                    assert.equal(hosts.length, 1);
                    const singbox = format === 'singbox';
                    const serialized = singbox
                        ? await new SingBoxGeneratorService(templateService).generateConfig(hosts)
                        : await new MihomoGeneratorService(templateService).generateConfig(
                              hosts,
                              format === 'stash',
                          );
                    const config = (singbox ? JSON.parse(serialized) : load(serialized)) as {
                        outbounds: {
                            transport: { host?: string; headers?: Record<string, string> };
                        }[];
                        proxies: { 'ws-opts': { headers: Record<string, string> } }[];
                    };
                    const options = singbox
                        ? config.outbounds[0].transport
                        : config.proxies[0]['ws-opts'];
                    const headers = options.headers ?? {};
                    const hostHeaders = Object.entries(headers).filter(
                        ([key]) => key.toLowerCase() === 'host',
                    );

                    if (singbox && transport === 'httpupgrade') {
                        assert.equal(
                            config.outbounds[0].transport.host,
                            override ?? 'header.example',
                        );
                        assert.deepEqual(hostHeaders, []);
                    } else {
                        assert.equal(hostHeaders.length, 1);
                        assert.equal(hostHeaders[0][1], override ?? 'header.example');
                    }
                    assert.equal(headers['X-Custom'], 'retained');
                }
            }
        });
    }
}
