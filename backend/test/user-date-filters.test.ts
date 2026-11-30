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
const DATE_FIELDS = [
    'createdAt',
    'expireAt',
    'lastTrafficResetAt',
    'subRevokedAt',
    'userTraffic.onlineAt',
    'userTraffic.firstConnectedAt',
];
const FIRST = '2026-01-01T00:00:00Z';
const SECOND = '2026-01-02T00:00:00Z';
const THIRD = '2026-01-03T00:00:00Z';

test(
    'user date filters reject years that Prisma cannot bind as RFC 3339 dates',
    { skip: !databaseUrl },
    async () => {
        await withDateUsers(async (query) => {
            for (const value of [
                '-000001-01-01T00:00:00Z',
                '+010000-01-01T00:00:00Z',
            ]) {
                assert.deepEqual(await query('expireAt', value, 'lessThan'), []);
                assert.deepEqual(await query('expireAt', [FIRST, value], 'between'), []);
            }
        });
    },
);

async function withDateUsers(
    run: (query: (id: string, value: unknown, mode?: string) => Promise<bigint[]>) => Promise<void>,
) {
    const isolatedUrl = new URL(databaseUrl!);
    assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
    isolatedUrl.searchParams.set('schema', 'pg_temp');
    const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
    try {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`CREATE TEMP TABLE users (
                id bigint PRIMARY KEY, created_at timestamp, expire_at timestamp,
                last_traffic_reset_at timestamp, sub_revoked_at timestamp
            ) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE user_traffic (
                id bigint PRIMARY KEY, online_at timestamp, first_connected_at timestamp
            ) ON COMMIT DROP`;
            await tx.$executeRaw`INSERT INTO users VALUES
                (1, ${new Date(FIRST)}, ${new Date(FIRST)}, ${new Date(FIRST)}, ${new Date(FIRST)}),
                (2, ${new Date(SECOND)}, ${new Date(SECOND)}, ${new Date(SECOND)}, ${new Date(SECOND)}),
                (3, ${new Date(THIRD)}, ${new Date(THIRD)}, ${new Date(THIRD)}, ${new Date(THIRD)}),
                (4, NULL, NULL, NULL, NULL)`;
            await tx.$executeRaw`INSERT INTO user_traffic SELECT id, expire_at, expire_at FROM users`;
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
                        mode === undefined
                            ? undefined
                            : ({ [id]: mode } as GetUsersQueryDto['filterModes']),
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

test(
    'user date filters apply comparison modes and preserve default equality and UTC offsets',
    { skip: !databaseUrl },
    async () => {
        await withDateUsers(async (query) => {
            for (const field of DATE_FIELDS) {
                for (const [mode, expected] of [
                    ['lessThan', [1n]],
                    ['lessThanOrEqualTo', [1n, 2n]],
                    ['greaterThan', [3n]],
                    ['greaterThanOrEqualTo', [2n, 3n]],
                    ['equals', [2n]],
                    ['contains', [2n]],
                    [undefined, [2n]],
                ] as const) {
                    assert.deepEqual(
                        await query(field, '2026-01-02T03:00:00+03:00', mode),
                        expected,
                        `${field} ${mode}`,
                    );
                }
            }
        });
    },
);

test(
    'user date ranges support open and inclusive bounds without accepting malformed values',
    { skip: !databaseUrl },
    async () => {
        await withDateUsers(async (query) => {
            for (const field of DATE_FIELDS) {
                for (const [value, expected] of [
                    [
                        [FIRST, SECOND],
                        [1n, 2n],
                    ],
                    [
                        [null, SECOND],
                        [1n, 2n],
                    ],
                    [
                        [SECOND, null],
                        [2n, 3n],
                    ],
                    [
                        ['', SECOND],
                        [1n, 2n],
                    ],
                    [
                        [SECOND, ''],
                        [2n, 3n],
                    ],
                    [
                        [null, null],
                        [1n, 2n, 3n, 4n],
                    ],
                    [[SECOND, FIRST], []],
                ] as const) {
                    assert.deepEqual(
                        await query(field, value, 'between'),
                        expected,
                        `${field} ${JSON.stringify(value)}`,
                    );
                }
                for (const value of [
                    SECOND,
                    {},
                    [FIRST, SECOND, THIRD],
                    ['invalid', SECOND],
                    [FIRST, 'invalid'],
                    [true, SECOND],
                ]) {
                    assert.deepEqual(
                        await query(field, value, 'between'),
                        [],
                        `${field} ${JSON.stringify(value)}`,
                    );
                }
                for (const value of [
                    null,
                    true,
                    false,
                    {},
                    [SECOND],
                    '',
                    'invalid',
                    NaN,
                    Infinity,
                ]) {
                    assert.deepEqual(
                        await query(field, value, 'lessThan'),
                        [],
                        `${field} ${JSON.stringify(value)}`,
                    );
                }
            }
        });
    },
);
