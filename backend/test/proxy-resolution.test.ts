import type { TypedConfigService } from '../src/common/config/app-config';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { USERS_STATUS } from '../libs/contract/constants';
import { HostWithRawInbound } from '../src/modules/hosts/entities/host-with-inbound-tag.entity';
import { SubscriptionSettingsEntity } from '../src/modules/subscription-settings/entities/subscription-settings.entity';
import { ResolveProxyConfigService } from '../src/modules/subscription-template/resolve-proxy/resolve-proxy-config.service';

const service = new ResolveProxyConfigService(
    { getOrThrow: () => 'subscription.example' } as unknown as TypedConfigService,
    { get: async () => ({ hostKeys: {} }) } as unknown as SumiSettingsService,
    {} as SumiUsersRepository,
);
const user = {
    status: USERS_STATUS.ACTIVE,
    vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
} as UserEntity;
const subscriptionSettings = new SubscriptionSettingsEntity({ isShowCustomRemarks: false });

function createHost(remark: string) {
    return new HostWithRawInbound({
        remark,
        address: 'vpn.example',
        port: 443,
        vlessRouteId: null,
        rawInbound: { tag: 'vless', protocol: 'vless', settings: { clients: [] } },
        inboundTag: 'vless',
        xrayJsonTemplate: null,
    });
}

test('resolved proxy names stay unique when host names contain generated suffixes', async () => {
    for (const names of [
        ['A', 'A', 'A ^~2~^'],
        ['A ^~2~^', 'A', 'A'],
        ['A', 'A', 'A ^~2~^', 'A ^~2~^ ^~1~^', 'A ^~3~^', 'A', 'A ^~2~^'],
    ]) {
        const resolved = await service.resolveProxyConfig({
            hosts: names.map(createHost),
            user,
            subscriptionSettings,
        });
        const remarks = resolved.map((proxy) => proxy.finalRemark);
        assert.equal(remarks.length, names.length);
        assert.equal(new Set(remarks).size, names.length, JSON.stringify(remarks));
    }
});

test('ordinary repeated proxy names retain their existing numbering', async () => {
    const resolved = await service.resolveProxyConfig({
        hosts: ['A', 'A', 'A', 'B ^~1~^', 'B ^~1~^'].map(createHost),
        user,
        subscriptionSettings,
    });
    assert.deepEqual(
        resolved.map((proxy) => proxy.finalRemark),
        ['A', 'A ^~2~^', 'A ^~3~^', 'B ^~1~^', 'B ^~1~^ ^~1~^'],
    );
});

test('TCP HTTP masking applies host and path overrides when the inbound has no request', async () => {
    const host = createHost('TCP HTTP');
    host.host = 'mask.example';
    host.path = '/mask';
    host.rawInbound = {
        tag: 'vless',
        protocol: 'vless',
        settings: { clients: [] },
        streamSettings: { network: 'tcp', tcpSettings: { header: { type: 'http' } } },
    };
    const [proxy] = await service.resolveProxyConfig({ hosts: [host], user, subscriptionSettings });
    assert.equal(proxy.transport, 'tcp');
    if (proxy.transport !== 'tcp') assert.fail('Expected TCP transport');
    const header = proxy.transportOptions.header;
    if (header?.type !== 'http') assert.fail('Expected HTTP masking');
    assert.deepEqual(header.request?.headers?.Host, ['mask.example']);
    assert.deepEqual(header.request?.path, ['/mask']);
});

test('random host choices expand wildcards in address, SNI and HTTP Host', async () => {
    const host = createHost('Randomized host');
    host.address = '*.one.example,*.two.example';
    host.sni = '*.one.example,*.two.example';
    host.host = '*.one.example,*.two.example';
    host.rawInbound = {
        tag: 'vless',
        protocol: 'vless',
        settings: { clients: [] },
        streamSettings: { network: 'ws', security: 'tls', tlsSettings: {}, wsSettings: {} },
    };
    const [proxy] = await service.resolveProxyConfig({ hosts: [host], user, subscriptionSettings });
    assert.match(proxy.address, /^[a-z0-9]{10}\.(one|two)\.example$/);
    if (proxy.security !== 'tls' || proxy.transport !== 'ws') assert.fail('Expected TLS over WS');
    assert.match(proxy.securityOptions.serverName ?? '', /^[a-z0-9]{10}\.(one|two)\.example$/);
    assert.match(proxy.transportOptions.host ?? '', /^[a-z0-9]{10}\.(one|two)\.example$/);
});
