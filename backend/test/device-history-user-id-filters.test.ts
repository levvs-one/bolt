import type { DB } from '../prisma/generated/types';
import type { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

import {
    CamelCasePlugin,
    DummyDriver,
    Kysely,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
} from 'kysely';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { HwidUserDevicesConverter } from '../src/modules/hwid-user-devices/hwid-user-devices.converter';
import { HwidUserDevicesRepository } from '../src/modules/hwid-user-devices/repositories/hwid-user-devices.repository';
import { UserSubscriptionRequestHistoryRepository } from '../src/modules/user-subscription-request-history/repositories/user-subscription-request-history.repository';
import { UserSubscriptionRequestHistoryConverter } from '../src/modules/user-subscription-request-history/user-subscription-request-history.converter';

const kysely = new Kysely<DB>({
    dialect: {
        createDriver: () => new DummyDriver(),
        createAdapter: () => new PostgresAdapter(),
        createQueryCompiler: () => new PostgresQueryCompiler(),
        createIntrospector: (db) => new PostgresIntrospector(db),
    },
    plugins: [new CamelCasePlugin()],
});
after(() => kysely.destroy());

const host = {} as TransactionHost<TransactionalAdapterPrisma>;
const queryBuilder = new TxKyselyService(kysely);
const hwidRepository = new HwidUserDevicesRepository(
    host,
    queryBuilder,
    new HwidUserDevicesConverter(),
);
const historyRepository = new UserSubscriptionRequestHistoryRepository(
    host,
    new UserSubscriptionRequestHistoryConverter(),
    queryBuilder,
);
const repositories = [
    {
        name: 'HWID devices',
        query: (value: unknown, mode?: string) =>
            hwidRepository['applyHwidFilters'](
                kysely.selectFrom('hwidUserDevices').select('userId'),
                [{ id: 'userId', value }],
                mode ? { userId: mode } : undefined,
            ).compile(),
    },
    {
        name: 'subscription request history',
        query: (value: unknown, mode?: string) =>
            historyRepository['applySubHistoryFilters'](
                kysely.selectFrom('userSubscriptionRequestHistory').select('userId'),
                [{ id: 'userId', value }],
                mode ? { userId: mode } : undefined,
            ).compile(),
    },
];

for (const { name, query } of repositories) {
    test(`${name} matches complete user IDs instead of substrings for every text mode`, () => {
        for (const mode of [undefined, 'contains', 'equals', 'startsWith', 'endsWith']) {
            const compiled = query('1', mode);
            assert.match(compiled.sql, /where "[^"]+"\."user_id" = \$1$/);
            assert.deepEqual(compiled.parameters, [1n]);
        }
    });

    test(`${name} binds int64 user IDs without losing precision`, () => {
        for (const value of [
            '9223372036854775807',
            '-9223372036854775808',
            '9007199254740993',
            Number.MAX_SAFE_INTEGER,
            1,
            ' 1 ',
            '001',
        ]) {
            const compiled = query(value);
            assert.match(compiled.sql, /where "[^"]+"\."user_id" = \$1$/);
            assert.deepEqual(compiled.parameters, [BigInt(value)]);
        }
    });

    test(`${name} rejects invalid user IDs without dropping the filter or binding an overflow`, () => {
        for (const value of [
            '9223372036854775808',
            '-9223372036854775809',
            '1.5',
            'invalid',
            '1%',
            '1\0',
            '',
            ' ',
            1.5,
            Number.MAX_SAFE_INTEGER + 1,
            NaN,
            Infinity,
            null,
            undefined,
            true,
            false,
            [],
            [1],
            {},
        ]) {
            const compiled = query(value);
            assert.match(compiled.sql, /where false$/, String(value));
            assert.deepEqual(compiled.parameters, []);
        }
    });
}

test('HWID text filters and subscription history record-ID filters keep their existing modes', () => {
    for (const [mode, operator, parameter] of [
        ['contains', 'ilike', '%device%'],
        ['equals', '=', 'device'],
        ['startsWith', 'ilike', 'device%'],
        ['endsWith', 'ilike', '%device'],
    ]) {
        const compiled = hwidRepository['applyHwidFilters'](
            kysely.selectFrom('hwidUserDevices').select('userId'),
            [{ id: 'deviceModel', value: 'device' }],
            { deviceModel: mode },
        ).compile();
        assert.ok(compiled.sql.includes(`"device_model" ${operator} $1`));
        assert.deepEqual(compiled.parameters, [parameter]);
    }
    const compiled = historyRepository['applySubHistoryFilters'](
        kysely.selectFrom('userSubscriptionRequestHistory').select('id'),
        [{ id: 'id', value: '1' }],
    ).compile();
    assert.ok(compiled.sql.includes('CAST(id AS TEXT) like $1'));
    assert.deepEqual(compiled.parameters, ['%1%']);
});
