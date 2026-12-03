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
import { NodesUsageHistoryConverter } from '../src/modules/nodes-usage-history/nodes-usage-history.converter';
import { NodesUsageHistoryRepository } from '../src/modules/nodes-usage-history/repositories/nodes-usage-history.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const NODE_UUID = '11111111-1111-4111-8111-111111111111';
const START = new Date('2026-03-01T00:00:00Z');
const END = new Date('2026-03-01T23:59:59.999Z');
const DATES = ['2026-03-01'];

for (const timezone of ['UTC', 'Europe/Moscow', 'America/Los_Angeles']) {
    for (const kind of ['daily', 'top', 'series', 'recent'] as const) {
        test(
            `node traffic ${kind} retains UTC days with PostgreSQL ${timezone}`,
            { skip: !databaseUrl },
            async () => {
                const isolatedUrl = new URL(databaseUrl!);
                assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
                isolatedUrl.searchParams.set('schema', 'pg_temp');
                const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
                try {
                    await prisma.$transaction(async (tx) => {
                        await tx.$queryRaw`SELECT set_config('TimeZone', ${timezone}, true)`;
                        await tx.$executeRaw`CREATE TEMP TABLE nodes (
                        id bigint PRIMARY KEY, uuid uuid, name text, country_code text
                    ) ON COMMIT DROP`;
                        await tx.$executeRaw`CREATE TEMP TABLE nodes_usage_history (
                        node_uuid uuid, created_at timestamp, total_bytes bigint
                    ) ON COMMIT DROP`;
                        await tx.$executeRaw`INSERT INTO nodes VALUES (1, ${NODE_UUID}::uuid, 'Node', 'DE')`;
                        if (kind === 'recent') {
                            await tx.$executeRaw`INSERT INTO nodes_usage_history VALUES
                                (${NODE_UUID}::uuid, (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days' + INTERVAL '1 minute', 30),
                                (${NODE_UUID}::uuid, (NOW() AT TIME ZONE 'UTC') - INTERVAL '7 days' - INTERVAL '1 minute', 100)`;
                        } else {
                            await tx.$executeRaw`INSERT INTO nodes_usage_history VALUES
                                (${NODE_UUID}::uuid, TIMESTAMP '2026-02-28 23:30:00', 1),
                                (${NODE_UUID}::uuid, TIMESTAMP '2026-03-01 00:01:00', 10),
                                (${NODE_UUID}::uuid, TIMESTAMP '2026-03-01 23:30:00', 20),
                                (${NODE_UUID}::uuid, TIMESTAMP '2026-03-02 00:30:00', 100)`;
                        }
                        const host = {
                            tx,
                        } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                        const module = NestJsPrismaKyselyModule.forRoot({
                            plugins: [new CamelCasePlugin()],
                        });
                        const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
                        const kysely = await provider.useFactory(host);
                        try {
                            const repository = new NodesUsageHistoryRepository(
                                host,
                                new TxKyselyService(kysely),
                                new NodesUsageHistoryConverter(),
                            );
                            if (kind === 'recent') {
                                const rows = await repository.get7DaysStats();
                                assert.equal(
                                    rows.reduce((total, row) => total + BigInt(row.totalBytes), 0n),
                                    30n,
                                );
                                return;
                            }
                            if (kind === 'daily') {
                                assert.deepEqual(
                                    await repository.getDailyTrafficSum(START, END, DATES),
                                    [30],
                                );
                                return;
                            }
                            const rows =
                                kind === 'top'
                                    ? await repository.getTopNodesByTraffic(START, END, 20)
                                    : await repository.getNodesUsageByRange(START, END, DATES);
                            assert.equal(rows.length, 1);
                            assert.equal(rows[0].uuid, NODE_UUID);
                            assert.equal(String(rows[0].total), '30');
                            if (kind === 'series') {
                                assert.ok('data' in rows[0]);
                                assert.ok(Array.isArray(rows[0].data));
                                assert.deepEqual(rows[0].data.map(String), ['30']);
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
    }
}
