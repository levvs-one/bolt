import { ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { CreateNodeCommand } from '../libs/contract/commands/nodes/create.command';
import { UpdateNodeCommand } from '../libs/contract/commands/nodes/update.command';
import { CreateNodeBodyDto } from '../src/modules/nodes/dtos/create-node.request.dto';
import { UpdateNodeBodyDto } from '../src/modules/nodes/dtos/update-node.dto';

const node = {
    uuid: '921f85e4-89ea-4623-94a1-bd510fb8ba26',
    name: 'Validation node',
    address: 'node.example',
    configProfile: {
        activeConfigProfileUuid: '303b51c2-1d82-4d29-8862-9d3be97edaf0',
        activeInbounds: [],
    },
};

const invalidValues = {
    port: [1.5, 0, 65536],
    trafficLimitBytes: [0.5, -1, Number.MAX_SAFE_INTEGER + 1],
    notifyPercent: [0.5, -1, 101],
    trafficResetDay: [1.5, 0, 32],
};

for (const [name, schema] of Object.entries({
    create: CreateNodeCommand.RequestBodySchema,
    update: UpdateNodeCommand.RequestBodySchema,
})) {
    for (const [field, values] of Object.entries(invalidValues)) {
        test(`node ${name} rejects fractional and out-of-range ${field}`, () => {
            for (const value of [...values, NaN, Infinity]) {
                assert.equal(
                    schema.safeParse({ ...node, [field]: value }).success,
                    false,
                    String(value),
                );
            }
        });
    }

    test(`node ${name} preserves valid numeric boundaries and fractional multipliers`, () => {
        for (const [port, trafficLimitBytes, notifyPercent, trafficResetDay] of [
            [1, 0, 0, 1],
            [65535, Number.MAX_SAFE_INTEGER, 100, 31],
        ]) {
            const result = schema.parse({
                ...node,
                port,
                trafficLimitBytes,
                notifyPercent,
                trafficResetDay,
                consumptionMultiplier: 1.5,
                nodeConsumptionMultiplier: 2.5,
            });
            assert.equal(result.trafficLimitBytes, trafficLimitBytes);
            assert.equal(result.notifyPercent, notifyPercent);
            assert.equal(result.trafficResetDay, trafficResetDay);
            assert.equal(result.port, port);
            assert.equal(result.consumptionMultiplier, 1.5);
            assert.equal(result.nodeConsumptionMultiplier, 2.5);
        }
    });
}

for (const [name, dto] of Object.entries({
    create: CreateNodeBodyDto,
    update: UpdateNodeBodyDto,
})) {
    test(`node ${name} reports a fractional byte limit as 400 before BigInt conversion`, () => {
        assert.throws(
            () =>
                new ZodValidationPipe().transform(
                    { ...node, trafficLimitBytes: 1.5 },
                    { type: 'body', metatype: dto },
                ),
            (error) => error instanceof BadRequestException && error.getStatus() === 400,
        );
    });
}
