import type { ZodType } from 'zod';

import { createZodDto, ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';

import { DropConnectionsCommand } from '../libs/contract/commands/connections/drop-connections.command';
import { AddManyUsersToInternalSquadCommand } from '../libs/contract/commands/internal-squads/bulk-actions/add-many-users-to-internal-squad.command';
import { DeleteManyUsersFromInternalSquadCommand } from '../libs/contract/commands/internal-squads/bulk-actions/delete-many-users-from-internal-squad.command';
import { BulkAllUpdateUsersCommand } from '../libs/contract/commands/users/bulk-all/bulk-all-update-users.command';
import { BulkDeleteUsersCommand } from '../libs/contract/commands/users/bulk/bulk-delete-users.command';
import { BulkExtendExpirationDateCommand } from '../libs/contract/commands/users/bulk/bulk-extend-expiration-date.command';
import { BulkResetTrafficUsersCommand } from '../libs/contract/commands/users/bulk/bulk-reset-traffic-users.command';
import { BulkRevokeUsersSubscriptionCommand } from '../libs/contract/commands/users/bulk/bulk-revoke-users-subscription.command';
import { BulkUpdateUsersSquadsCommand } from '../libs/contract/commands/users/bulk/bulk-update-users-squads.command';
import { BulkUpdateUsersCommand } from '../libs/contract/commands/users/bulk/bulk-update-users.command';
import { UpdateUserCommand } from '../libs/contract/commands/users/update-user.command';

const schemas: Record<string, ZodType> = {
    delete: BulkDeleteUsersCommand.RequestBodySchema,
    extend: BulkExtendExpirationDateCommand.RequestBodySchema,
    reset: BulkResetTrafficUsersCommand.RequestBodySchema,
    revoke: BulkRevokeUsersSubscriptionCommand.RequestBodySchema,
    update: BulkUpdateUsersCommand.RequestBodySchema,
    'update squads': BulkUpdateUsersSquadsCommand.RequestBodySchema,
    'add to squad': AddManyUsersToInternalSquadCommand.RequestBodySchema,
    'remove from squad': DeleteManyUsersFromInternalSquadCommand.RequestBodySchema,
    'drop connections': DropConnectionsCommand.RequestBodySchema,
};

for (const allUsers of [false, true]) {
    const schema: ZodType = allUsers
        ? BulkAllUpdateUsersCommand.RequestBodySchema
        : BulkUpdateUsersCommand.RequestBodySchema;
    const dto = createZodDto(schema);
    const pipe = new ZodValidationPipe();
    const body = (telegramId: number | null | undefined) =>
        allUsers ? { telegramId } : { userIds: [1], fields: { telegramId } };

    test(`bulk update ${allUsers ? 'all' : 'selected'} users rejects fractional and unsafe Telegram IDs`, () => {
        for (const telegramId of [1.5, 1e30, Number.MAX_SAFE_INTEGER + 1]) {
            const request = body(telegramId);
            assert.equal(schema.safeParse(request).success, false, String(telegramId));
            assert.throws(
                () => pipe.transform(request, { type: 'body', metatype: dto }),
                (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
            );
        }
    });

    test(`bulk update ${allUsers ? 'all' : 'selected'} users preserves valid and cleared Telegram IDs`, () => {
        for (const telegramId of [
            -1001234567890,
            0,
            123456789,
            Number.MAX_SAFE_INTEGER,
            null,
            undefined,
        ]) {
            assert.equal(schema.safeParse(body(telegramId)).success, true, String(telegramId));
        }
    });
}

test('updating a user rejects invalid numeric IDs through the real validation pipe', () => {
    const schema = UpdateUserCommand.RequestBodySchema;
    const dto = createZodDto(schema);
    const pipe = new ZodValidationPipe();

    for (const id of [1.5, 1e30, Number.MAX_SAFE_INTEGER + 1, 0, -1]) {
        assert.equal(schema.safeParse({ id }).success, false, String(id));
        assert.throws(
            () => pipe.transform({ id }, { type: 'body', metatype: dto }),
            (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
        );
    }
});

test('updating a user preserves valid IDs and lookup by username', () => {
    for (const body of [{ id: 1 }, { id: Number.MAX_SAFE_INTEGER }, { username: 'test-user' }]) {
        assert.equal(UpdateUserCommand.RequestBodySchema.safeParse(body).success, true);
    }
});

for (const [name, schema] of Object.entries(schemas)) {
    const dto = createZodDto(schema);
    const pipe = new ZodValidationPipe();
    const body = (userIds: number[]) =>
        name === 'drop connections'
            ? { dropBy: { by: 'userIds', userIds }, targetNodes: { target: 'allNodes' } }
            : { userIds, extendDays: 1, fields: {}, activeInternalSquads: [] };

    test(`${name} rejects invalid IDs before queuing work or touching the database`, () => {
        for (const userId of [1.5, 1e30, Number.MAX_SAFE_INTEGER + 1, 0, -1]) {
            const request = body([1, userId]);

            assert.equal(schema.safeParse(request).success, false, String(userId));
            assert.throws(
                () => pipe.transform(request, { type: 'body', metatype: dto }),
                (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
            );
        }
    });

    test(`${name} preserves valid numeric IDs and the existing empty-list rejection`, () => {
        assert.doesNotThrow(() =>
            pipe.transform(body([1, Number.MAX_SAFE_INTEGER]), { type: 'body', metatype: dto }),
        );
        assert.equal(schema.safeParse(body([])).success, false);
    });
}
