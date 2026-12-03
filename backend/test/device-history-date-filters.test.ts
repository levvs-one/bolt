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
import { HwidUserDevicesConverter } from '../src/modules/hwid-user-devices/hwid-user-devices.converter';
import { HwidUserDevicesRepository } from '../src/modules/hwid-user-devices/repositories/hwid-user-devices.repository';
import { UserSubscriptionRequestHistoryRepository } from '../src/modules/user-subscription-request-history/repositories/user-subscription-request-history.repository';
import { UserSubscriptionRequestHistoryConverter } from '../src/modules/user-subscription-request-history/user-subscription-request-history.converter';

const databaseUrl = process.env.TEST_DATABASE_URL;
const FIRST = '2026-01-01T00:00:00Z';
const SECOND = '2026-01-02T00:00:00Z';
type DateQuery = (value: unknown) => Promise<bigint[]>;

async function withDates(run: (queries: Record<string, DateQuery>) => Promise<void>) {
    const isolatedUrl = new URL(databaseUrl!);
    assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
    isolatedUrl.searchParams.set('schema', 'pg_temp');
    const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
    try {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`CREATE TEMP TABLE hwid_user_devices (
                user_id bigint PRIMARY KEY, created_at timestamp
            ) ON COMMIT DROP`;
            await tx.$executeRaw`CREATE TEMP TABLE user_subscription_request_history (
                id bigint PRIMARY KEY, request_at timestamp
            ) ON COMMIT DROP`;
            await tx.$executeRaw`INSERT INTO hwid_user_devices VALUES
                (1, ${new Date(FIRST)}), (2, ${new Date(SECOND)}), (3, ${new Date(0)})`;
            await tx.$executeRaw`INSERT INTO user_subscription_request_history
                SELECT user_id, created_at FROM hwid_user_devices`;
            const host = { tx } as unknown as TransactionHost<TransactionalAdapterPrisma>;
            const module = NestJsPrismaKyselyModule.forRoot({ plugins: [new CamelCasePlugin()] });
            const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
            const kysely = await provider.useFactory(host);
            try {
                const queryBuilder = new TxKyselyService(kysely);
                const devices = new HwidUserDevicesRepository(
                    host,
                    queryBuilder,
                    new HwidUserDevicesConverter(),
                );
                const history = new UserSubscriptionRequestHistoryRepository(
                    host,
                    new UserSubscriptionRequestHistoryConverter(),
                    queryBuilder,
                );
                await run({
                    devices: async (value) => {
                        const rows = await devices['applyHwidFilters'](
                            kysely
                                .selectFrom('hwidUserDevices')
                                .select('userId as id')
                                .orderBy('userId'),
                            [{ id: 'createdAt', value }],
                        ).execute();
                        return rows.map(({ id }: { id: bigint }) => id);
                    },
                    history: async (value) => {
                        const rows = await history['applySubHistoryFilters'](
                            kysely
                                .selectFrom('userSubscriptionRequestHistory')
                                .select('id')
                                .orderBy('id'),
                            [{ id: 'requestAt', value }],
                        ).execute();
                        return rows.map(({ id }: { id: bigint }) => id);
                    },
                });
            } finally {
                await kysely.destroy();
            }
        });
    } finally {
        await prisma.$disconnect();
    }
}

for (const name of ['devices', 'history']) {
    test(
        `${name} date filters reject years that Prisma cannot bind`,
        { skip: !databaseUrl },
        async () => {
            await withDates(async (queries) => {
                for (const value of ['-000001-01-01T00:00:00Z', '+010000-01-01T00:00:00Z']) {
                    assert.deepEqual(await queries[name](value), []);
                }
            });
        },
    );

    test(
        `${name} date filters reject malformed values instead of matching the Unix epoch`,
        { skip: !databaseUrl },
        async () => {
            await withDates(async (queries) => {
                for (const value of [
                    null,
                    true,
                    false,
                    [],
                    [FIRST],
                    {},
                    '',
                    ' ',
                    'invalid',
                    '2026\0',
                ]) {
                    assert.deepEqual(await queries[name](value), [], JSON.stringify(value));
                }
            });
        },
    );

    test(
        `${name} date filters match exact timestamps, offsets and numeric milliseconds`,
        { skip: !databaseUrl },
        async () => {
            await withDates(async (queries) => {
                assert.deepEqual(await queries[name](FIRST), [1n]);
                assert.deepEqual(await queries[name]('2026-01-01T03:00:00+03:00'), [1n]);
                assert.deepEqual(await queries[name](SECOND), [2n]);
                assert.deepEqual(await queries[name](Date.parse(SECOND)), [2n]);
                assert.deepEqual(await queries[name](0), [3n]);
            });
        },
    );
}
