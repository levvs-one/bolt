import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import { load } from 'js-yaml';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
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

const PUBLIC_KEY = Buffer.alloc(32, 2).toString('base64url');
const PRIVATE_KEY = Buffer.alloc(32, 1).toString('base64url');
const PIN_HEX = 'ab'.repeat(32);
const CLIENT_TIMEOUT_MS = 10_000;
const mihomoBinary = process.env.TEST_MIHOMO_BINARY;

for (const uploadSecurity of ['tls', 'reality'] as const) {
    for (const security of ['tls', 'reality', 'none', undefined] as const) {
        for (const allowInsecure of [false, true]) {
            test(`Mihomo XHTTP ${uploadSecurity} upload uses ${security} download with allowInsecure=${allowInsecure}`, async () => {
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
                    pinnedPeerCertSha256: uploadSecurity === 'tls' ? PIN_HEX : null,
                    rawInbound: {
                        tag: 'vless',
                        protocol: 'vless',
                        settings: { clients: [] },
                        streamSettings: {
                            network: 'xhttp',
                            security: uploadSecurity,
                            tlsSettings: {
                                serverName: 'upload.example',
                                fingerprint: 'chrome',
                                alpn: ['h3'],
                            },
                            realitySettings: {
                                serverNames: ['upload.example'],
                                fingerprint: 'chrome',
                                privateKey: PRIVATE_KEY,
                                shortIds: ['1234'],
                            },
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
                                            publicKey: PUBLIC_KEY,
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
                const yaml = await generator.generateConfig(hosts);
                const config = load(yaml) as {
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
                assert.equal(download.tls, security === 'tls' || security === 'reality');
                assert.equal(download.fingerprint, '');
                assert.equal(download['name-cert-verify'], '');
                assert.equal(download.server, 'download.example');
                assert.equal(download.port, 8443);
                assert.equal(download.path, '/download');
                assert.equal(download.host, 'download-http.example');
                if (security === 'reality') {
                    assert.equal(download.servername, 'download-reality.example');
                    assert.equal(download['client-fingerprint'], 'firefox');
                    assert.equal(download['skip-cert-verify'], false);
                    assert.deepEqual(download.alpn, []);
                    assert.deepEqual(download['reality-opts'], {
                        'public-key': PUBLIC_KEY,
                        'short-id': 'abcd',
                        'support-x25519mlkem768': true,
                    });
                } else if (security === 'tls') {
                    assert.equal(download.servername, 'download-tls.example');
                    assert.equal(download['client-fingerprint'], 'safari');
                    assert.deepEqual(download.alpn, ['h2']);
                    assert.equal(download['skip-cert-verify'], allowInsecure);
                    assert.deepEqual(download['reality-opts'], { 'public-key': '' });
                } else {
                    assert.equal(download.servername, '');
                    assert.equal(download['client-fingerprint'], '');
                    assert.equal(download['skip-cert-verify'], false);
                    assert.deepEqual(download.alpn, []);
                    assert.deepEqual(download['reality-opts'], { 'public-key': '' });
                }
                if (mihomoBinary) {
                    const child = spawnSync(
                        mihomoBinary,
                        [
                            '-t',
                            '-d',
                            dirname(mihomoBinary),
                            '-config',
                            Buffer.from(yaml).toString('base64'),
                        ],
                        { encoding: 'utf8', timeout: CLIENT_TIMEOUT_MS, windowsHide: true },
                    );
                    assert.equal(
                        child.status,
                        0,
                        child.error?.message ?? child.stderr + child.stdout,
                    );
                }
            });
        }
    }
}
