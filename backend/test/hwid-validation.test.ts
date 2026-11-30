import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CreateUserHwidDeviceCommand } from '../libs/contract/commands/hwid/create-user-hwid-device.command';
import { DeleteAllUserHwidDevicesCommand } from '../libs/contract/commands/hwid/delete-all-user-hwid-devices.command';
import { DeleteUserHwidDeviceCommand } from '../libs/contract/commands/hwid/delete-user-hwid-device.command';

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
