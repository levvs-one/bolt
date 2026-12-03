import type { THostMapper } from '../libs/contract/models';
import type { TypedConfigService } from '../src/common/config/app-config';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HostMapperSchema } from '../libs/contract/models';
import { HostWithRawInbound } from '../src/modules/hosts/entities/host-with-inbound-tag.entity';
import { SubscriptionSettingsEntity } from '../src/modules/subscription-settings/entities/subscription-settings.entity';
import { XrayGeneratorService } from '../src/modules/subscription-template/generators/xray.generator.service';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const resolver = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const generator = new XrayGeneratorService({} as SumiSettingsService);
const PLUGIN = 'obfs-local;obfs=http;obfs-host=cdn.example.org';
const PASSWORD = 'test-password';
const REMARK = 'Shadowsocks #1';

async function generate(operations?: THostMapper['base64']) {
    const hosts = await resolver.resolveProxyConfig({
        hosts: [
            new HostWithRawInbound({
                remark: REMARK,
                address: 'vpn.example',
                port: 443,
                vlessRouteId: null,
                inboundTag: 'shadowsocks',
                xrayJsonTemplate: null,
                excludeFromSubscriptionTypes: [],
                mapper: HostMapperSchema.parse({ base64: operations }),
                rawInbound: {
                    tag: 'shadowsocks',
                    protocol: 'shadowsocks',
                    settings: { method: 'chacha20-ietf-poly1305', password: PLUGIN },
                },
            }),
        ],
        user: { status: 'ACTIVE', ssPassword: PASSWORD } as UserEntity,
        subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
    });
    assert.equal(hosts.length, 1);
    const links = generator.generateLinks(hosts, false);
    assert.equal(links.length, 1);
    const link = new URL(links[0]);
    assert.equal(
        Buffer.from(link.username, 'base64').toString(),
        `chacha20-ietf-poly1305:${PASSWORD}`,
    );
    assert.equal(decodeURIComponent(link.hash.slice(1)), REMARK);
    return link;
}

test('Shadowsocks preserves and encodes query parameters set by Host Mapper', async () => {
    const extra = 'path/with spaces?key=a&b=#тест+%';
    const link = await generate([
        { op: 'set', to: 'plugin', value: PLUGIN },
        { op: 'set', to: 'extra', value: extra },
        { op: 'set', to: 'uot', value: false },
        { op: 'set', to: 'level', value: 0 },
    ]);
    assert.deepEqual(
        [...link.searchParams],
        [
            ['plugin', PLUGIN],
            ['extra', extra],
            ['uot', 'false'],
            ['level', '0'],
        ],
    );
    assert.equal(link.pathname, '/');
    assert.ok(link.search.includes(`plugin=${encodeURIComponent(PLUGIN)}`));
});

test('Shadowsocks preserves query parameters copied from the raw inbound', async () => {
    const link = await generate([{ op: 'copy', from: 'settings.password', to: 'plugin' }]);
    assert.equal(link.searchParams.get('plugin'), PLUGIN);
});

test('Shadowsocks omits query parameters removed by a later mapper operation', async () => {
    const link = await generate([
        { op: 'set', to: 'plugin', value: PLUGIN },
        { op: 'set', to: 'extra', value: 'retained' },
        { op: 'unset', to: 'plugin' },
    ]);
    assert.deepEqual([...link.searchParams], [['extra', 'retained']]);
});

for (const operations of [
    undefined,
    [
        { op: 'set', to: 'plugin', value: PLUGIN },
        { op: 'unset', to: 'plugin' },
    ] satisfies THostMapper['base64'],
]) {
    test(`Shadowsocks without ${operations ? 'remaining' : 'mapped'} query parameters preserves the original URI`, async () => {
        const link = await generate(operations);
        const credentials = Buffer.from(`chacha20-ietf-poly1305:${PASSWORD}`).toString('base64');
        assert.equal(
            link.href,
            `ss://${credentials}@vpn.example:443#${encodeURIComponent(REMARK)}`,
        );
    });
}
