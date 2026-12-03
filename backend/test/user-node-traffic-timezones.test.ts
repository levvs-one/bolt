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
import { NodesUserUsageHistoryConverter } from '../src/modules/nodes-user-usage-history/nodes-user-usage-history.converter';
import { NodesUserUsageHistoryRepository } from '../src/modules/nodes-user-usage-history/repositories/nodes-user-usage-history.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const NODE_UUID = '11111111-1111-4111-8111-111111111111';
const START = new Date('2026-03-01T00:00:00Z');
const END = new Date('2026-03-01T23:59:59.999Z');
const END_EXCLUSIVE = new Date('2026-03-02T00:00:00Z');
const DATES = ['2026-03-01'];

for (const timezone of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    test(
        `daily traffic retention uses the UTC cutoff with PostgreSQL ${timezone}`,
        { skip: !databaseUrl },
        async () => {
            const isolatedUrl = new URL(databaseUrl!);
            assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
            isolatedUrl.searchParams.set('schema', 'pg_temp');
            const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
            try {
                await prisma.$transaction(async (tx) => {
                    await tx.$queryRaw`SELECT set_config('TimeZone', ${timezone}, true)`;
                    await tx.$executeRaw`CREATE TEMP TABLE nodes_user_usage_history (
                    created_at date, total_bytes bigint
                ) ON COMMIT DROP`;
                    await tx.$executeRaw`INSERT INTO nodes_user_usage_history VALUES
                    ((NOW() AT TIME ZONE 'UTC')::date - 15, 1),
                    ((NOW() AT TIME ZONE 'UTC')::date - 14, 30),
                    ((NOW() AT TIME ZONE 'UTC')::date - 13, 100)`;
                    const host = { tx } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                    const repository = new NodesUserUsageHistoryRepository(
                        host,
                        {} as TxKyselyService,
                        new NodesUserUsageHistoryConverter(),
                    );
                    assert.equal(await repository.cleanOldUsageRecords(), 2);
                    assert.deepEqual(
                        await tx.$queryRaw`SELECT total_bytes FROM nodes_user_usage_history`,
                        [{ total_bytes: 100n }],
                    );
                });
            } finally {
                await prisma.$disconnect();
            }
        },
    );
}

for (const timezone of ['UTC', 'Europe/Moscow', 'America/Los_Angeles']) {
    for (const kind of [
        'user-daily',
        'node-daily',
        'nodes-daily',
        'user-series',
        'user-top-nodes',
        'node-top-users',
        'nodes-top-users',
        'new-users',
        'node-usage',
    ]) {
        test(
            `user-node traffic ${kind} uses UTC dates with PostgreSQL ${timezone}`,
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
                        await tx.$executeRaw`CREATE TEMP TABLE users (
                            id bigint PRIMARY KEY, username text, created_at timestamp
                        ) ON COMMIT DROP`;
                        await tx.$executeRaw`CREATE TEMP TABLE nodes_user_usage_history (
                            node_id bigint, user_id bigint, created_at date, total_bytes bigint
                        ) ON COMMIT DROP`;
                        await tx.$executeRaw`INSERT INTO nodes VALUES (1, ${NODE_UUID}::uuid, 'Node', 'DE')`;
                        await tx.$executeRaw`INSERT INTO users VALUES (1, 'user', TIMESTAMP '2026-03-01 00:01:00')`;
                        await tx.$executeRaw`INSERT INTO nodes_user_usage_history VALUES
                            (1, 1, DATE '2026-02-28', 1),
                            (1, 1, DATE '2026-03-01', 30),
                            (1, 1, DATE '2026-03-02', 100)`;
                        const host = {
                            tx,
                        } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                        const module = NestJsPrismaKyselyModule.forRoot({
                            plugins: [new CamelCasePlugin()],
                        });
                        const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
                        const kysely = await provider.useFactory(host);
                        try {
                            const repository = new NodesUserUsageHistoryRepository(
                                host,
                                new TxKyselyService(kysely),
                                new NodesUserUsageHistoryConverter(),
                            );
                            switch (kind) {
                                case 'user-daily':
                                    assert.deepEqual(
                                        await repository.getUserDailyTrafficSum(
                                            1n,
                                            START,
                                            END,
                                            DATES,
                                        ),
                                        [30],
                                    );
                                    break;
                                case 'node-daily':
                                    assert.deepEqual(
                                        await repository.getNodeDailyTrafficSum(
                                            1n,
                                            START,
                                            END,
                                            DATES,
                                        ),
                                        [30],
                                    );
                                    break;
                                case 'nodes-daily':
                                    assert.deepEqual(
                                        await repository.getNodesDailyTrafficSum(
                                            [1n],
                                            START,
                                            END,
                                            DATES,
                                        ),
                                        [30],
                                    );
                                    break;
                                case 'user-series': {
                                    const result = await repository.getUserNodesUsageByRange(
                                        1n,
                                        START,
                                        END,
                                        DATES,
                                    );
                                    assert.equal(result.length, 1);
                                    assert.equal(String(result[0].total), '30');
                                    assert.deepEqual(result[0].data.map(String), ['30']);
                                    break;
                                }
                                case 'user-top-nodes': {
                                    const result = await repository.getTopUserNodesByTraffic(
                                        1n,
                                        START,
                                        END,
                                    );
                                    assert.equal(result.length, 1);
                                    assert.equal(String(result[0].total), '30');
                                    break;
                                }
                                case 'node-top-users': {
                                    const result = await repository.getTopNodeUsersByTraffic(
                                        1n,
                                        START,
                                        END,
                                    );
                                    assert.equal(result.length, 1);
                                    assert.equal(String(result[0].total), '30');
                                    break;
                                }
                                case 'nodes-top-users': {
                                    const result = await repository.getTopNodesUsersByTraffic(
                                        [1n],
                                        START,
                                        END,
                                    );
                                    assert.equal(result.length, 1);
                                    assert.equal(String(result[0].total), '30');
                                    break;
                                }
                                case 'new-users':
                                    assert.equal(
                                        await repository.getNewUsersTrafficByRange(
                                            START,
                                            END_EXCLUSIVE,
                                        ),
                                        30n,
                                    );
                                    break;
                                case 'node-usage':
                                    assert.deepEqual(
                                        await repository.getNodeUsage({
                                            nodesUuids: [NODE_UUID],
                                            start: START,
                                            end: END,
                                            minTotalBytes: 0,
                                        }),
                                        {
                                            nodes: [
                                                {
                                                    uuid: NODE_UUID,
                                                    users: [{ id: 1, totalBytes: 30 }],
                                                },
                                            ],
                                        },
                                    );
                                    break;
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
