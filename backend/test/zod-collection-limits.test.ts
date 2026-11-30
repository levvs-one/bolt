import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GetRawSubscriptionByShortUuidCommand } from '../libs/contract/commands/subscriptions/get-by/get-raw-subscription-by-short-uuid.command';
import { BulkDeleteUsersCommand } from '../libs/contract/commands/users/bulk/bulk-delete-users.command';
import { BulkExtendExpirationDateCommand } from '../libs/contract/commands/users/bulk/bulk-extend-expiration-date.command';
import { BulkResetTrafficUsersCommand } from '../libs/contract/commands/users/bulk/bulk-reset-traffic-users.command';

const OVERSIZED_USER_BATCH_SIZE = 10_000;

test('preserves the raw subscription query default after the Zod upgrade', () => {
    const schema = GetRawSubscriptionByShortUuidCommand.RequestQuerySchema;
    assert.deepEqual(schema.parse({}), { withDisabledHosts: false });
    assert.deepEqual(schema.parse({ withDisabledHosts: 'false' }), { withDisabledHosts: false });
    assert.deepEqual(schema.parse({ withDisabledHosts: 'true' }), { withDisabledHosts: true });
});

for (const command of [
    BulkDeleteUsersCommand,
    BulkExtendExpirationDateCommand,
    BulkResetTrafficUsersCommand,
]) {
    test(`${command.url} rejects oversized batches without building an issue for every user`, () => {
        const result = command.RequestBodySchema.safeParse({
            userIds: Array(OVERSIZED_USER_BATCH_SIZE).fill('invalid'),
            extendDays: 1,
        });

        assert.equal(result.success, false);
        assert.ok(result.error);
        assert.equal(result.error.issues.length, 1);
        assert.equal(result.error.issues[0].code, 'too_big');
        assert.deepEqual(result.error.issues[0].path, ['userIds']);
    });

    test(`${command.url} preserves the valid request contract`, () => {
        assert.equal(
            command.RequestBodySchema.safeParse({ userIds: [1, 2], extendDays: 1 }).success,
            true,
        );
    });
}
