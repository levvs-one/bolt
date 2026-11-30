import type { TypedConfigService } from '../src/common/config/app-config';
import type { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UserEntity } from '../src/modules/users/entities';
import type { TCPHeaderHTTP, TCPHeaderNone } from 'xray-typed';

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
    getCachedTemplateByType: async () => ({}),
} as unknown as SubscriptionTemplateService);

async function generateProxy(header?: TCPHeaderHTTP | TCPHeaderNone, override = false) {
    const host = new HostWithRawInbound({
        remark: 'TCP HTTP',
        address: 'vpn.example',
        port: 443,
        vlessRouteId: null,
        inboundTag: 'vless',
        xrayJsonTemplate: null,
        excludeFromSubscriptionTypes: [],
        mapper: {},
        host: override ? 'override.example' : null,
        path: override ? '/override' : null,
        rawInbound: {
            tag: 'vless',
            protocol: 'vless',
            settings: { clients: [] },
            streamSettings: { network: 'tcp', tcpSettings: { header } },
        },
    });
    const hosts = await resolver.resolveProxyConfig({
        hosts: [host],
        user: {
            status: USERS_STATUS.ACTIVE,
            vlessUuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
        } as UserEntity,
        subscriptionSettings: new SubscriptionSettingsEntity({ isShowCustomRemarks: false }),
    });
    const result = load(await generator.generateConfig(hosts)) as {
        proxies: Record<string, unknown>[];
    };
    assert.equal(result.proxies.length, 1);
    return result.proxies[0];
}

test('preserves HTTP masking method, paths and array-valued headers in Mihomo YAML', async () => {
    const request = {
        method: 'POST',
        path: ['/media', '/status'],
        headers: { Host: ['one.example', 'two.example'], 'X-Custom': ['one', 'two'] },
    };
    const proxy = await generateProxy({ type: 'http', request });

    assert.equal(proxy.network, 'http');
    assert.deepEqual(proxy['http-opts'], request);
});

test('preserves resolved host and path overrides alongside the original method and headers', async () => {
    const proxy = await generateProxy(
        {
            type: 'http',
            request: {
                method: 'HEAD',
                path: ['/original'],
                headers: { Host: ['original.example'], 'X-Custom': ['value'] },
            },
        },
        true,
    );

    assert.deepEqual(proxy['http-opts'], {
        method: 'HEAD',
        path: ['/override'],
        headers: { Host: ['override.example'], 'X-Custom': ['value'] },
    });
});

test('preserves the default HTTP request when the inbound omits it', async () => {
    const proxy = await generateProxy({ type: 'http' });

    assert.equal(proxy.network, 'http');
    assert.deepEqual(proxy['http-opts'], {
        method: 'GET',
        headers: {
            'Accept-Encoding': ['gzip', 'deflate'],
            Connection: ['keep-alive'],
            Pragma: ['no-cache'],
        },
    });
});

test('keeps plain TCP free of HTTP options', async () => {
    for (const header of [undefined, { type: 'none' } as const]) {
        const proxy = await generateProxy(header);

        assert.equal(proxy.network, 'tcp');
        assert.equal(Object.hasOwn(proxy, 'http-opts'), false);
        assert.equal(Object.hasOwn(proxy, 'tcp-opts'), false);
    }
});
