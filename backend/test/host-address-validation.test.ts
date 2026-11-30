import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CreateHostCommand } from '../libs/contract/commands/hosts/create.command';
import { UpdateHostCommand } from '../libs/contract/commands/hosts/update.command';

const host = {
    uuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
    inbound: {
        configProfileUuid: '303b51c2-1d82-4d29-8862-9d3be97edaf0',
        configProfileInboundUuid: 'd1557cd2-617f-43cf-9ba0-aaf457b514ea',
    },
    remark: 'Validation host',
    port: 443,
};

for (const [name, schema] of Object.entries({
    create: CreateHostCommand.RequestBodySchema,
    update: UpdateHostCommand.RequestBodySchema,
})) {
    test(`host ${name} extracts hostnames without losing IPv6 addresses`, () => {
        for (const [address, expected] of [
            [' https://vpn.example.com:8443/path?query#hash ', 'vpn.example.com'],
            ['vpn.example.com:8443', 'vpn.example.com'],
            ['https://[2001:db8::1]:8443/path', '2001:db8::1'],
            ['[2001:db8::1]:8443', '2001:db8::1'],
            ['2001:db8::1', '2001:db8::1'],
            ['*.example.com', '*.example.com'],
            ['https://one.example:8443/a, [::1]:8080', 'one.example,::1'],
        ]) {
            const result = schema.parse({ ...host, address });
            assert.equal(result.address, expected, address);
            assert.equal(result.port, host.port);
        }
    });

    test(`host ${name} rejects empty or invalid normalized addresses`, () => {
        for (const address of [
            '',
            ' ',
            'https://',
            '/path',
            '?query',
            '#fragment',
            'one.example,',
            ',one.example',
            'one.example, /path',
            'two words',
            'user@one.example',
            '[not-ipv6]',
            'one.example:invalid',
        ]) {
            assert.equal(schema.safeParse({ ...host, address }).success, false, address);
        }
    });

    test(`host ${name} preserves empty optional SNI and Host overrides`, () => {
        const result = schema.parse({ ...host, address: 'vpn.example', sni: '', host: null });
        assert.equal(result.sni, '');
        assert.equal(result.host, null);
        const withHostPort = schema.parse({
            ...host,
            address: 'vpn.example',
            host: 'http.example:8080',
        });
        assert.equal(withHostPort.host, 'http.example:8080');
    });
}
