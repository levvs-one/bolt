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
    'ID filters reject int64 overflows without sending invalid values to Postgres',
    { skip: !databaseUrl },
    async () => {
        const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
        try {
            await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`CREATE TEMP TABLE users (id bigint PRIMARY KEY) ON COMMIT DROP`;
                await tx.$executeRaw`INSERT INTO users VALUES (1), (9223372036854775807), (-9223372036854775808)`;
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
                    for (const value of [
                        '9223372036854775808',
                        '-9223372036854775809',
                        '1.5',
                        'invalid',
                    ]) {
                        const query = repository['applyUsersFilters'](
                            kysely.selectFrom('users').select('id'),
                            [{ id: 'id', value }],
                        );
                        assert.deepEqual(await query.execute(), []);
                    }
                    for (const value of ['1', '9223372036854775807', '-9223372036854775808']) {
                        const query = repository['applyUsersFilters'](
                            kysely.selectFrom('users').select('id'),
                            [{ id: 'id', value }],
                        );
                        assert.deepEqual(await query.execute(), [{ id: BigInt(value) }]);
                    }
                } finally {
                    await kysely.destroy();
                }
            });
        } finally {
            await prisma.$disconnect();
        }
    },
);
