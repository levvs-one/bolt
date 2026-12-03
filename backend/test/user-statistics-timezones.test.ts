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

for (const [timezone, databaseTimezone] of [
    ['UTC', 'UTC'],
    ['Asia/Tokyo', 'UTC'],
    ['America/Los_Angeles', 'UTC'],
    ['UTC', 'Europe/Moscow'],
]) {
    for (const now of ['2026-03-01T01:00:00Z', '2026-03-31T23:30:00Z']) {
        test(
            `user statistics use UTC at ${now} with process=${timezone} database=${databaseTimezone}`,
            { skip: !databaseUrl },
            async (context) => {
                const previousTimezone = process.env.TZ;
                process.env.TZ = timezone;
                context.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
                const isolatedUrl = new URL(databaseUrl!);
                assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
                isolatedUrl.searchParams.set('schema', 'pg_temp');
                const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
                try {
                    await prisma.$transaction(async (tx) => {
                        await tx.$queryRaw`SELECT set_config('TimeZone', ${databaseTimezone}, true)`;
                        await tx.$executeRaw`CREATE TEMP TABLE users (
                        id bigint PRIMARY KEY, created_at timestamp, expire_at timestamp
                    ) ON COMMIT DROP`;
                        await tx.$executeRaw`INSERT INTO users VALUES
                        (1, TIMESTAMP '2026-02-28 23:59:00', TIMESTAMP '2026-03-01 00:01:00'),
                        (2, TIMESTAMP '2026-03-01 00:01:00', TIMESTAMP '2026-03-31 23:00:00'),
                        (3, TIMESTAMP '2026-03-31 23:00:00', TIMESTAMP '2026-04-02 00:01:00')`;
                        const host = {
                            tx,
                        } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                        const module = NestJsPrismaKyselyModule.forRoot({
                            plugins: [new CamelCasePlugin()],
                        });
                        const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
                        const kysely = await provider.useFactory(host);
                        try {
                            const repository = new UsersRepository(
                                host,
                                new TxKyselyService(kysely),
                                new UserConverter(),
                            );
                            assert.deepEqual(await repository.getUsersRecap(), {
                                total: 3,
                                newUsersThisMonth: 2,
                            });
                            assert.deepEqual(
                                await repository.getUsersDigestByRange(
                                    new Date('2026-03-01T00:00:00Z'),
                                    new Date('2026-04-01T00:00:00Z'),
                                ),
                                { createdCount: 2, expiredCount: 2 },
                            );
                        } finally {
                            await kysely.destroy();
                        }
                    });
                } finally {
                    await prisma.$disconnect();
                    if (previousTimezone === undefined) delete process.env.TZ;
                    else process.env.TZ = previousTimezone;
                }
            },
        );
    }
}
