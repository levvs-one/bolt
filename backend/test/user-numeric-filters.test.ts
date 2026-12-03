import type { DB } from '../prisma/generated/types';
import type { GetUsersQueryDto } from '../src/modules/users/dtos';
import type { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { PrismaClient } from '@prisma/client';
import { CamelCasePlugin, Kysely } from 'kysely';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FactoryProvider } from '@nestjs/common';

import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { UsersRepository } from '../src/modules/users/repositories/users.repository';
import { UserConverter } from '../src/modules/users/users.converter';

const databaseUrl = process.env.TEST_DATABASE_URL;
const NUMERIC_FIELDS = [
    'hwidDeviceLimit',
    'trafficLimitBytes',
    'usedTrafficBytes',
    'userTraffic.lifetimeUsedTrafficBytes',
];
const PRECISE_LIMIT = '9007199254740993';

async function withNumericUsers(
    run: (query: (id: string, value: unknown, mode: string) => Promise<bigint[]>) => Promise<void>,
) {
    const isolatedUrl = new URL(databaseUrl!);
    assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
    isolatedUrl.searchParams.set('schema', 'pg_temp');
    const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
    try {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`CREATE TEMP TABLE users (
                id bigint PRIMARY KEY, hwid_device_limit integer, traffic_limit_bytes bigint
            ) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE user_traffic (
                id bigint PRIMARY KEY, used_traffic_bytes bigint, lifetime_used_traffic_bytes bigint
            ) ON COMMIT DROP`;
            await tx.$executeRaw`INSERT INTO users VALUES
                (1, 1, 9007199254740992), (2, 2, 9007199254740993), (3, 0, 0)`;
            await tx.$executeRaw`INSERT INTO user_traffic SELECT id, traffic_limit_bytes, traffic_limit_bytes FROM users`;
            const host = { tx } as unknown as TransactionHost<TransactionalAdapterPrisma>;
            const module = NestJsPrismaKyselyModule.forRoot({ plugins: [new CamelCasePlugin()] });
            const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
            const kysely = await provider.useFactory(host);
            try {
                const repository = new UsersRepository(
                    host,
                    new TxKyselyService(kysely),
                    new UserConverter(),
                );
                await run(async (id, value, mode) => {
                    const query = repository['applyUsersFilters'](
                        kysely
                            .selectFrom('users')
                            .innerJoin('userTraffic', 'userTraffic.id', 'users.id')
                            .select('users.id')
                            .orderBy('users.id'),
                        [{ id, value }],
                        { [id]: mode } as GetUsersQueryDto['filterModes'],
                    );
                    return (await query.execute()).map(({ id }: { id: bigint }) => id);
                });
            } finally {
                await kysely.destroy();
            }
        });
    } finally {
        await prisma.$disconnect();
    }
}

for (const field of NUMERIC_FIELDS) {
    for (const [mode, value] of [
        ['equals', ['invalid']],
        ['equals', ['1\0']],
        ['between', { from: 1, to: 2 }],
        ['between', ['invalid', '2']],
        ['between', ['1', 'Infinity']],
        ['equals', '0e100000'],
        ['equals', '1e-100000'],
        ['equals', null],
        ['unexpected-mode', '1'],
    ] as const) {
        test(
            `numeric ${field} rejects malformed ${mode} values: ${JSON.stringify(value)}`,
            { skip: !databaseUrl },
            async () => {
                await withNumericUsers(async (query) =>
                    assert.deepEqual(await query(field, value, mode), []),
                );
            },
        );
    }
    test(
        `numeric ${field} accepts valid matching, arrays and open ranges`,
        { skip: !databaseUrl },
        async () => {
            await withNumericUsers(async (query) => {
                const first = field === 'hwidDeviceLimit' ? '1' : '9007199254740992';
                const second = field === 'hwidDeviceLimit' ? '2' : PRECISE_LIMIT;
                assert.deepEqual(await query(field, [first, second], 'equals'), [1n, 2n]);
                assert.deepEqual(await query(field, ['', second], 'between'), [1n, 2n, 3n]);
                assert.deepEqual(await query(field, [first, null], 'between'), [1n, 2n]);
                assert.deepEqual(await query(field, ['1', '9223372036854775808'], 'between'), [
                    1n,
                    2n,
                ]);
                const fraction = field === 'hwidDeviceLimit' ? '1.5' : '9007199254740992.5';
                assert.deepEqual(await query(field, fraction, 'equals'), []);
                assert.deepEqual(await query(field, fraction, 'greaterThan'), [2n]);
                assert.deepEqual(await query(field, [fraction, null], 'between'), [2n]);
                assert.deepEqual(
                    await query(field, 1.5, 'lessThan'),
                    field === 'hwidDeviceLimit' ? [1n, 3n] : [3n],
                );
                assert.deepEqual(
                    await query(field, '1e0', 'equals'),
                    field === 'hwidDeviceLimit' ? [1n] : [],
                );
                assert.deepEqual(
                    await query(field, '0', 'contains'),
                    field === 'hwidDeviceLimit' ? [3n] : [1n, 2n, 3n],
                );
                for (const mode of ['contains', 'startsWith', 'endsWith']) {
                    const expected = await query(field, '0', mode);
                    for (const value of ['000', '0.0', '0e0']) {
                        assert.deepEqual(await query(field, value, mode), expected);
                    }
                }
            });
        },
    );
}

for (const field of NUMERIC_FIELDS.slice(1)) {
    test(
        `numeric ${field} preserves exact int64 equality and range boundaries`,
        { skip: !databaseUrl },
        async () => {
            await withNumericUsers(async (query) => {
                assert.deepEqual(await query(field, PRECISE_LIMIT, 'equals'), [2n]);
                assert.deepEqual(await query(field, [PRECISE_LIMIT, PRECISE_LIMIT], 'between'), [
                    2n,
                ]);
                assert.deepEqual(await query(field, PRECISE_LIMIT, 'greaterThanOrEqualTo'), [2n]);
                assert.deepEqual(await query(field, PRECISE_LIMIT, 'contains'), [2n]);
            });
        },
    );
}

test(
    'HWID comparisons accept int64 operands without overflowing int32 columns',
    { skip: !databaseUrl },
    async () => {
        await withNumericUsers(async (query) =>
            assert.deepEqual(await query('hwidDeviceLimit', '2147483648', 'lessThan'), [
                1n,
                2n,
                3n,
            ]),
        );
    },
);
