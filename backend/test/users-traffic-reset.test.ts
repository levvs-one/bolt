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
    'traffic resets and status sync never reactivate an expired limited user',
    { skip: !databaseUrl },
    async () => {
        const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
        try {
            await prisma.$transaction(async (tx) => {
                // Temporary tables shadow the shared stand tables only on this connection.
                await tx.$executeRaw`CREATE TEMP TABLE users (
                id bigint PRIMARY KEY, status varchar(10), traffic_limit_strategy text,
                expire_at timestamp, created_at timestamp, last_traffic_reset_at timestamp,
                last_triggered_threshold integer, traffic_limit_bytes bigint
            ) ON COMMIT DROP`;
                await tx.$executeRaw`CREATE TEMP TABLE user_traffic (
                id bigint PRIMARY KEY, used_traffic_bytes bigint
            ) ON COMMIT DROP`;
                await tx.$executeRaw`INSERT INTO users VALUES
                (1, 'LIMITED', 'DAY', CURRENT_TIMESTAMP - INTERVAL '1 day', CURRENT_TIMESTAMP - INTERVAL '1 month', NULL, 90, 1000),
                (2, 'LIMITED', 'DAY', CURRENT_TIMESTAMP + INTERVAL '1 day', CURRENT_TIMESTAMP - INTERVAL '1 month', NULL, 90, 1000),
                (3, 'DISABLED', 'DAY', CURRENT_TIMESTAMP + INTERVAL '1 day', CURRENT_TIMESTAMP - INTERVAL '1 month', NULL, 90, 1000),
                (4, 'LIMITED', 'MONTH', CURRENT_TIMESTAMP + INTERVAL '1 day', CURRENT_TIMESTAMP - INTERVAL '1 month', NULL, 90, 1000)`;
                await tx.$executeRaw`INSERT INTO user_traffic VALUES (1, 1200), (2, 1200), (3, 1200), (4, 1200)`;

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
                    const enabled = await repository.resetLimitedUserTraffic('DAY');
                    const users = await kysely
                        .selectFrom('users')
                        .innerJoin('userTraffic', 'users.id', 'userTraffic.id')
                        .select([
                            'users.id',
                            'users.status',
                            'userTraffic.usedTrafficBytes',
                            'lastTriggeredThreshold',
                        ])
                        .orderBy('users.id')
                        .execute();

                    assert.deepEqual(enabled, [{ id: 2n }]);
                    assert.deepEqual(
                        users.map(({ id, status, usedTrafficBytes, lastTriggeredThreshold }) => [
                            id,
                            status,
                            usedTrafficBytes,
                            lastTriggeredThreshold,
                        ]),
                        [
                            [1n, 'LIMITED', 0n, 0],
                            [2n, 'ACTIVE', 0n, 0],
                            [3n, 'DISABLED', 1200n, 90],
                            [4n, 'LIMITED', 1200n, 90],
                        ],
                    );

                    await kysely
                        .updateTable('users')
                        .set({ status: 'LIMITED' })
                        .where('id', '=', 2n)
                        .execute();
                    assert.equal(await repository.bulkSyncLimitedUsers(), 1);
                    const synchronized = await kysely
                        .selectFrom('users')
                        .select(['id', 'status'])
                        .orderBy('id')
                        .execute();
                    assert.deepEqual(synchronized, [
                        { id: 1n, status: 'LIMITED' },
                        { id: 2n, status: 'ACTIVE' },
                        { id: 3n, status: 'DISABLED' },
                        { id: 4n, status: 'LIMITED' },
                    ]);
                } finally {
                    await kysely.destroy();
                }
            });
        } finally {
            await prisma.$disconnect();
        }
    },
);
