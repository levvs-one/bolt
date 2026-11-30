import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CreateUserCommand } from '../libs/contract/commands/users/create-user.command';

const user = { username: 'validation-user', expireAt: '2030-01-01T00:00:00Z' };

test('rejects short UUIDs normalized by clients into parent URL paths', () => {
    for (const shortUuid of ['.', '..']) {
        assert.equal(
            CreateUserCommand.RequestBodySchema.safeParse({ ...user, shortUuid }).success,
            false,
            shortUuid,
        );
    }
});

test('preserves other URL-safe short UUIDs and automatic generation', () => {
    for (const shortUuid of [undefined, 'user_1-~', 'user.name', '...', '.user', 'user..']) {
        const result = CreateUserCommand.RequestBodySchema.safeParse({ ...user, shortUuid });
        assert.equal(result.success, true, String(shortUuid));
        if (result.success) assert.equal(result.data.shortUuid, shortUuid);
    }
});
