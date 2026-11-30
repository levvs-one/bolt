import type { DB } from '../prisma/generated/types';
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

test(
    'batches existing user rows across sparse IDs and updates each user once',
    { skip: !databaseUrl },
    async () => {
        const isolatedDatabaseUrl = new URL(databaseUrl!);
        isolatedDatabaseUrl.searchParams.set('schema', 'pg_temp');
        const prisma = new PrismaClient({ datasourceUrl: isolatedDatabaseUrl.toString() });
        try {
            await prisma.$transaction(async (tx) => {
                // Shadow the shared stand table for this connection only.
                await tx.$executeRaw`CREATE TEMP TABLE users (
                    id bigint PRIMARY KEY, expire_at timestamp, status text,
                    last_triggered_threshold integer, updated_at timestamp
                ) ON COMMIT DROP`;
                await tx.$executeRaw`INSERT INTO users VALUES
                    (1, TIMESTAMP '2026-01-01', 'ACTIVE', 90, CURRENT_TIMESTAMP),
                    (1000000001, TIMESTAMP '2026-01-01', 'ACTIVE', 90, CURRENT_TIMESTAMP)`;
                assert.equal(await tx.users.count(), 2);

                const transactionHost = {
                    tx,
                } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                const module = NestJsPrismaKyselyModule.forRoot({
                    plugins: [new CamelCasePlugin()],
                });
                const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
                const kysely = await provider.useFactory(transactionHost);
                const repository = new UsersRepository(
                    transactionHost,
                    new TxKyselyService(kysely),
                    new UserConverter(),
                );
                try {
                    const initial = await repository.getMinMaxBatchRange();
                    assert.equal(initial.ranges.length, 1);
                    assert.deepEqual(initial, {
                        ranges: [{ min: 1n, max: 1_000_000_001n }],
                    });
                    assert.equal(await repository.bulkAllExtendExpirationDate(3), 2);
                    assert.equal(
                        await repository.bulkUpdateAllUsersByRange({
                            fields: { status: 'DISABLED' },
                        }),
                        2,
                    );
                    const users = await kysely
                        .selectFrom('users')
                        .select(['id', 'expireAt', 'status', 'lastTriggeredThreshold'])
                        .orderBy('id')
                        .execute();
                    assert.deepEqual(
                        users.map(({ id, expireAt, status, lastTriggeredThreshold }) => ({
                            id,
                            expireAt: expireAt.toISOString(),
                            status,
                            lastTriggeredThreshold,
                        })),
                        [1n, 1_000_000_001n].map((id) => ({
                            id,
                            expireAt: '2026-01-04T00:00:00.000Z',
                            status: 'DISABLED',
                            lastTriggeredThreshold: 0,
                        })),
                    );

                    await tx.$executeRaw`INSERT INTO users (id) VALUES
                        (1000000002), (1000000003), (9223372036854775807)`;
                    assert.deepEqual(await repository.getMinMaxBatchRange(2), {
                        ranges: [
                            { min: 1n, max: 1_000_000_001n },
                            { min: 1_000_000_002n, max: 1_000_000_003n },
                            { min: 9_223_372_036_854_775_807n, max: 9_223_372_036_854_775_807n },
                        ],
                    });

                    await tx.$executeRaw`DELETE FROM users`;
                    assert.deepEqual(await repository.getMinMaxBatchRange(), { ranges: [] });
                    assert.equal(await repository.bulkAllExtendExpirationDate(3), 0);
                    assert.equal(
                        await repository.bulkUpdateAllUsersByRange({
                            fields: { status: 'DISABLED' },
                        }),
                        0,
                    );
                } finally {
                    await kysely.destroy();
                }
            });
        } finally {
            await prisma.$disconnect();
        }
    },
);
