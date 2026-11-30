import type { TypedConfigService } from '../src/common/config/app-config';

import { ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import type { CommandBus } from '@nestjs/cqrs';

import { CreateNodeCommand } from '../libs/contract/commands/nodes/create.command';
import { UpdateNodeCommand } from '../libs/contract/commands/nodes/update.command';
import { AxiosService } from '../src/common/axios/axios.service';
import { CreateNodeBodyDto } from '../src/modules/nodes/dtos/create-node.request.dto';
import { UpdateNodeBodyDto } from '../src/modules/nodes/dtos/update-node.dto';

const node = {
    uuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
    name: 'Validation node',
    port: 3000,
    configProfile: {
        activeConfigProfileUuid: '303b51c2-1d82-4d29-8862-9d3be97edaf0',
        activeInbounds: [],
    },
};

for (const [name, schema] of Object.entries({
    create: CreateNodeCommand.RequestBodySchema,
    update: UpdateNodeCommand.RequestBodySchema,
})) {
    test(`node ${name} extracts a single hostname or IP without changing the port`, () => {
        for (const [address, expected] of [
            [' https://node.example:8443/path?query#hash ', 'node.example'],
            ['node.example:8443', 'node.example'],
            ['https://[2001:db8::1]:8443/path', '2001:db8::1'],
            ['[2001:db8::1]:8443', '2001:db8::1'],
            ['2001:db8::1', '2001:db8::1'],
            ['http://127.0.0.1/path', '127.0.0.1'],
            ['localhost', 'localhost'],
            ['node-service', 'node-service'],
        ]) {
            const result = schema.parse({ ...node, address });
            assert.equal(result.address, expected, address);
            assert.equal(result.port, node.port);
        }
    });

    test(`node ${name} rejects unusable addresses, wildcards and randomized host lists`, () => {
        for (const address of [
            '',
            ' ',
            'https://',
            '/path',
            '?query',
            '#fragment',
            '..',
            '-invalid.example',
            'one.example,two.example',
            '*.example',
            'two words',
            'user@one.example',
            'node\0.example',
            '[not-ipv6]',
            'one.example:invalid',
        ]) {
            assert.equal(schema.safeParse({ ...node, address }).success, false, address);
        }
    });
}

for (const [name, dto] of Object.entries({
    create: CreateNodeBodyDto,
    update: UpdateNodeBodyDto,
})) {
    test(`node ${name} returns 400 for malformed addresses through the real validation pipe`, () => {
        assert.throws(
            () =>
                new ZodValidationPipe().transform(
                    { ...node, address: 'node\0.example' },
                    { type: 'body', metatype: dto },
                ),
            (error) => error instanceof BadRequestException && error.getStatus() === 400,
        );
    });
}

test('node update keeps the address optional', () => {
    assert.equal(UpdateNodeCommand.RequestBodySchema.parse({ uuid: node.uuid }).address, undefined);
});

test('node requests keep canonical and legacy bracketed IPv6 URLs usable', async () => {
    const service = new AxiosService({} as CommandBus, {} as TypedConfigService);
    let requestedUrl: string | undefined;
    service.axiosInstance.defaults.adapter = async (config) => {
        requestedUrl = config.url;
        return { data: { response: {} }, status: 200, statusText: 'OK', headers: {}, config };
    };
    for (const address of ['2001:db8::1', '[2001:db8::1]', '127.0.0.1', 'node.example']) {
        for (const port of [null, 3000]) {
            const result = await service.getNodeHealth({ address, port, proxyUrl: null });
            assert.equal(result.isOk, true);
            assert.ok(requestedUrl);
            const url = new URL(requestedUrl);
            assert.equal(url.protocol, 'https:');
            assert.equal(url.hostname, address.includes(':') ? '[2001:db8::1]' : address);
            assert.equal(url.port, port === null ? '' : String(port));
        }
    }
});
