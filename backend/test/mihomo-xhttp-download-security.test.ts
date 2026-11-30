import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import { load } from 'js-yaml';
import assert from 'node:assert/strict';
import { test } from 'node:test';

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
    getCachedTemplateByType: async () => ({}),
} as unknown as SubscriptionTemplateService);

for (const security of ['tls', 'reality'] as const) {
    for (const allowInsecure of [false, true]) {
        test(`Mihomo XHTTP download uses ${security} settings with TLS allowInsecure=${allowInsecure}`, async () => {
            const host = new HostWithRawInbound({
                remark: 'XHTTP',
                address: 'upload.example',
                port: 443,
                vlessRouteId: null,
                inboundTag: 'vless',
                xrayJsonTemplate: null,
                excludeFromSubscriptionTypes: [],
                mapper: {},
                mihomoX25519: true,
                rawInbound: {
                    tag: 'vless',
                    protocol: 'vless',
                    settings: { clients: [] },
                    streamSettings: {
                        network: 'xhttp',
                        security: 'tls',
                        tlsSettings: { serverName: 'upload.example', fingerprint: 'chrome' },
                        xhttpSettings: {
                            path: '/upload',
                            mode: 'auto',
                            extra: {
                                downloadSettings: {
                                    address: 'download.example',
                                    port: 8443,
                                    network: 'xhttp',
                                    security,
                                    tlsSettings: {
                                        serverName: 'download-tls.example',
                                        fingerprint: 'safari',
                                        alpn: ['h2'],
                                        allowInsecure,
                                    },
                                    realitySettings: {
                                        serverName: 'download-reality.example',
                                        fingerprint: 'firefox',
                                        publicKey: 'test-public-key',
                                        shortId: 'abcd',
                                    },
                                    xhttpSettings: {
                                        path: '/download',
                                        host: 'download-http.example',
                                    },
                                },
                            },
                        },
                    },
                },
            });
            const hosts = await resolver.resolveProxyConfig({
                hosts: [host],
                user: {
                    status: 'ACTIVE',
                    vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
                } as UserEntity,
                subscriptionSettings: new SubscriptionSettingsEntity({
                    isShowCustomRemarks: false,
                }),
            });
            assert.equal(hosts.length, 1);
            const config = load(await generator.generateConfig(hosts)) as {
                proxies: {
                    servername: string;
                    'client-fingerprint': string;
                    'xhttp-opts': { 'download-settings': Record<string, unknown> };
                }[];
            };
            assert.equal(config.proxies.length, 1);
            const proxy = config.proxies[0];
            assert.equal(proxy.servername, 'upload.example');
            assert.equal(proxy['client-fingerprint'], 'chrome');
            const download = proxy['xhttp-opts']['download-settings'];
            assert.equal(download.tls, true);
            assert.equal(download.server, 'download.example');
            assert.equal(download.port, 8443);
            assert.equal(download.path, '/download');
            assert.equal(download.host, 'download-http.example');
            if (security === 'reality') {
                assert.equal(download.servername, 'download-reality.example');
                assert.equal(download['client-fingerprint'], 'firefox');
                assert.equal(download['skip-cert-verify'], undefined);
                assert.equal(download.alpn, undefined);
                assert.deepEqual(download['reality-opts'], {
                    'public-key': 'test-public-key',
                    'short-id': 'abcd',
                    'support-x25519mlkem768': true,
                });
            } else {
                assert.equal(download.servername, 'download-tls.example');
                assert.equal(download['client-fingerprint'], 'safari');
                assert.deepEqual(download.alpn, ['h2']);
                assert.equal(download['skip-cert-verify'], allowInsecure ? true : undefined);
                assert.equal(download['reality-opts'], undefined);
            }
        });
    }
}
