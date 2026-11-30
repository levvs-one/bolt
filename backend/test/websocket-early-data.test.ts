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

const CASES: [string, string, number | undefined][] = [
    ['/ws?ed=2560&token=example', '/ws?token=example', 2560],
    ['/ws?token=example&ed=2560', '/ws?token=example', 2560],
    ['/ws?token=a%2fb+z&ed=2560&token=x%20y', '/ws?token=a%2fb+z&token=x%20y', 2560],
    ['/ws?ed=2560', '/ws', 2560],
    ['/ws?e%64=2560&ed=512&token=example', '/ws?token=example', 2560],
    ['/ws?ed=0&token=example', '/ws?token=example', 0],
    ['/ws?ed=invalid&token=example', '/ws?token=example', undefined],
    ['/ws?ed=12suffix&token=example', '/ws?token=example', undefined],
    ['/ws?ed=-1&token=example', '/ws?token=example', undefined],
    ['/ws?ed=1.5&token=example', '/ws?token=example', undefined],
    ['/ws?ed=4294967296&token=example', '/ws?token=example', undefined],
    ['/ws?token=example', '/ws?token=example', undefined],
    ['/ws?token=a%2fb+z', '/ws?token=a%2fb+z', undefined],
    ['/ws?embedded=ed%3D2560', '/ws?embedded=ed%3D2560', undefined],
    ['/ws', '/ws', undefined],
];

for (const format of ['singbox', 'mihomo', 'stash', 'clash'] as const) {
    test(`${format} extracts WebSocket early data without changing other query parameters`, async () => {
        for (const [path, expectedPath, expectedEarlyData] of CASES) {
            const hosts = await resolver.resolveProxyConfig({
                hosts: [
                    new HostWithRawInbound({
                        remark: 'WebSocket',
                        address: 'vpn.example',
                        port: 443,
                        vlessRouteId: null,
                        inboundTag: 'trojan',
                        xrayJsonTemplate: null,
                        excludeFromSubscriptionTypes: [],
                        mapper: {},
                        rawInbound: {
                            tag: 'trojan',
                            protocol: 'trojan',
                            settings: { clients: [] },
                            streamSettings: { network: 'ws', wsSettings: { path } },
                        },
                    }),
                ],
                user: {
                    status: USERS_STATUS.ACTIVE,
                    trojanPassword: 'test-password',
                } as UserEntity,
                subscriptionSettings: new SubscriptionSettingsEntity({
                    isShowCustomRemarks: false,
                }),
            });
            assert.equal(hosts.length, 1);
            let options: Record<string, unknown>;
            if (format === 'singbox') {
                const config = JSON.parse(
                    await new SingBoxGeneratorService(templateService).generateConfig(hosts),
                );
                options = config.outbounds[0].transport;
            } else {
                const serialized =
                    format === 'clash'
                        ? await new ClashGeneratorService(templateService).generateConfig(hosts)
                        : await new MihomoGeneratorService(templateService).generateConfig(
                              hosts,
                              format === 'stash',
                          );
                const config = load(serialized) as {
                    proxies: { 'ws-opts': Record<string, unknown> }[];
                };
                options = config.proxies[0]['ws-opts'];
            }
            const singbox = format === 'singbox';
            assert.equal(options.path, expectedPath, path);
            assert.equal(
                options[singbox ? 'max_early_data' : 'max-early-data'],
                expectedEarlyData,
                path,
            );
            assert.equal(
                options[singbox ? 'early_data_header_name' : 'early-data-header-name'],
                expectedEarlyData === undefined ? undefined : 'Sec-WebSocket-Protocol',
                path,
            );
        }
    });
}
