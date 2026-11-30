import { ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { CreateHostCommand } from '../libs/contract/commands/hosts/create.command';
import { UpdateHostCommand } from '../libs/contract/commands/hosts/update.command';
import { CreateHostBodyDto } from '../src/modules/hosts/dtos/create-host.dto';
import { UpdateHostBodyDto } from '../src/modules/hosts/dtos/update-host.dto';

const host = {
    uuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
    inbound: {
        configProfileUuid: '303b51c2-1d82-4d29-8862-9d3be97edaf0',
        configProfileInboundUuid: 'd1557cd2-617f-43cf-9ba0-aaf457b514ea',
    },
    remark: 'Certificate pin validation',
    address: 'vpn.example',
    port: 443,
};
const PIN_HEX = 'ab'.repeat(32);

for (const [name, schema] of Object.entries({
    create: CreateHostCommand.RequestBodySchema,
    update: UpdateHostCommand.RequestBodySchema,
})) {
    test(`host ${name} accepts Xray SHA-256 pin formats and empty overrides`, () => {
        for (const pin of [
            PIN_HEX,
            PIN_HEX.toUpperCase().match(/../g)!.join(':'),
            ` ${PIN_HEX} , ${'CD'.repeat(32)} `,
            '',
            ' ',
            null,
            undefined,
        ]) {
            const result = schema.parse({ ...host, pinnedPeerCertSha256: pin });
            assert.equal(result.pinnedPeerCertSha256, typeof pin === 'string' ? pin.trim() : pin);
        }
    });

    test(`host ${name} rejects malformed certificate pins before saving the host`, () => {
        for (const pin of [
            'invalid',
            PIN_HEX.slice(1),
            `${PIN_HEX}0`,
            `${PIN_HEX.slice(1)}g`,
            `,${PIN_HEX}`,
            `${PIN_HEX},`,
            `${PIN_HEX}, `,
            `${PIN_HEX},invalid`,
            Buffer.from(PIN_HEX, 'hex').toString('base64'),
        ]) {
            assert.equal(
                schema.safeParse({ ...host, pinnedPeerCertSha256: pin }).success,
                false,
                pin,
            );
        }
    });
}

for (const [name, dto] of Object.entries({
    create: CreateHostBodyDto,
    update: UpdateHostBodyDto,
})) {
    test(`host ${name} returns 400 for an invalid pin through the real validation pipe`, () => {
        const pipe = new ZodValidationPipe();
        assert.throws(
            () =>
                pipe.transform(
                    { ...host, pinnedPeerCertSha256: 'invalid' },
                    { type: 'body', metatype: dto },
                ),
            (error) => error instanceof BadRequestException && error.getStatus() === 400,
        );
    });
}
