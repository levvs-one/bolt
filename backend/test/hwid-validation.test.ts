import { ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { CreateUserHwidDeviceCommand } from '../libs/contract/commands/hwid/create-user-hwid-device.command';
import { DeleteAllUserHwidDevicesCommand } from '../libs/contract/commands/hwid/delete-all-user-hwid-devices.command';
import { DeleteUserHwidDeviceCommand } from '../libs/contract/commands/hwid/delete-user-hwid-device.command';
import { CreateUserHwidDeviceBodyDto } from '../src/modules/hwid-user-devices/dtos/create-user-hwid-device.dto';
import { DeleteUserHwidDeviceBodyDto } from '../src/modules/hwid-user-devices/dtos/delete-user-hwid-device.dto';

const schemas = {
    create: CreateUserHwidDeviceCommand.RequestBodySchema,
    delete: DeleteUserHwidDeviceCommand.RequestBodySchema,
    'delete-all': DeleteAllUserHwidDevicesCommand.RequestBodySchema,
};

for (const [name, schema] of Object.entries(schemas)) {
    test(`HWID ${name} rejects invalid numeric user IDs before reaching the database`, () => {
        for (const userId of [1.5, 1e30, Number.MAX_SAFE_INTEGER + 1, 0, -1]) {
            assert.equal(
                schema.safeParse({ userId, hwid: '0123456789' }).success,
                false,
                String(userId),
            );
        }
        for (const userId of [1, Number.MAX_SAFE_INTEGER]) {
            assert.equal(
                schema.safeParse({ userId, hwid: '0123456789' }).success,
                true,
                String(userId),
            );
        }
    });
}

const device = { userId: 1, hwid: '0123456789' };
const pipe = new ZodValidationPipe();

for (const field of ['platform', 'osVersion', 'deviceModel', 'userAgent', 'requestIp']) {
    test(`HWID creation rejects NUL in ${field} with 400 before persistence`, () => {
        for (const value of ['\0', 'prefix\0', '\0suffix', 'first\n\0last']) {
            assert.throws(
                () =>
                    pipe.transform(
                        { ...device, [field]: value },
                        { type: 'body', metatype: CreateUserHwidDeviceBodyDto },
                    ),
                (error) => error instanceof BadRequestException && error.getStatus() === 400,
            );
        }
        for (const value of ['', 'Android & iOS <device>', 'Устройство 日本語', 'first\nlast']) {
            const result = CreateUserHwidDeviceCommand.RequestBodySchema.parse({
                ...device,
                [field]: value,
            });
            assert.equal(result[field as keyof typeof result], value);
        }
        assert.deepEqual(CreateUserHwidDeviceCommand.RequestBodySchema.parse(device), device);
    });
}

test('HWID deletion rejects NUL without restricting legacy device identifiers', () => {
    assert.throws(
        () =>
            pipe.transform(
                { ...device, hwid: 'legacy\0device' },
                { type: 'body', metatype: DeleteUserHwidDeviceBodyDto },
            ),
        (error) => error instanceof BadRequestException && error.getStatus() === 400,
    );
    for (const hwid of ['legacy device', 'Устройство', 'short', '']) {
        assert.equal(
            DeleteUserHwidDeviceCommand.RequestBodySchema.parse({ ...device, hwid }).hwid,
            hwid,
        );
    }
});
