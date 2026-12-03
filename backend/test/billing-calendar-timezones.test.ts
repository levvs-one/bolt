import type { DB } from '../prisma/generated/types';
import type { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { PrismaClient } from '@prisma/client';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { CamelCasePlugin, Kysely } from 'kysely';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FactoryProvider } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { InfraBillingNodeConverter } from '../src/modules/infra-billing/converters/infra-billing-node.converter';
import { InfraBillingNodeRepository } from '../src/modules/infra-billing/repositories/infra-billing-node.repository';
import { InfraBillingNodesNotificationsTask } from '../src/scheduler/tasks/crm/infra-billing-nodes-notifications/infra-billing-nodes-notifications.task';

dayjs.extend(utc);

const databaseUrl = process.env.TEST_DATABASE_URL;
const PROVIDER_UUID = '11111111-1111-4111-8111-111111111111';
const offsets = {
    INFRA_BILLING_NODE_PAYMENT_IN_7_DAYS: 7,
    INFRA_BILLING_NODE_PAYMENT_IN_48HRS: 2,
    INFRA_BILLING_NODE_PAYMENT_IN_24HRS: 1,
    INFRA_BILLING_NODE_PAYMENT_DUE_TODAY: 0,
    INFRA_BILLING_NODE_PAYMENT_OVERDUE_24HRS: -1,
    INFRA_BILLING_NODE_PAYMENT_OVERDUE_48HRS: -2,
    INFRA_BILLING_NODE_PAYMENT_OVERDUE_7_DAYS: -7,
};

for (const [timezone, databaseTimezone] of [
    ['UTC', 'UTC'],
    ['Asia/Tokyo', 'UTC'],
    ['America/Los_Angeles', 'UTC'],
    ['UTC', 'Europe/Moscow'],
]) {
    for (const kind of ['summary', 'notifications']) {
        for (const now of ['2026-03-01T01:00:00Z', '2026-03-31T23:30:00Z']) {
            test(
                `billing ${kind} uses UTC at ${now} with process=${timezone} database=${databaseTimezone}`,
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
                            await tx.$executeRaw`CREATE TEMP TABLE nodes (uuid uuid, name text) ON COMMIT DROP`;
                            await tx.$executeRaw`CREATE TEMP TABLE infra_providers (uuid uuid, name text, login_url text) ON COMMIT DROP`;
                            await tx.$executeRaw`CREATE TEMP TABLE infra_billing_nodes (
                            uuid uuid, node_uuid uuid, provider_uuid uuid, name text, next_billing_at timestamp
                        ) ON COMMIT DROP`;
                            await tx.$executeRaw`CREATE TEMP TABLE infra_billing_history (amount double precision, billed_at timestamp) ON COMMIT DROP`;
                            await tx.$executeRaw`INSERT INTO infra_providers VALUES (${PROVIDER_UUID}::uuid, 'Provider', null)`;
                            const host = {
                                tx,
                            } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                            const module = NestJsPrismaKyselyModule.forRoot({
                                plugins: [new CamelCasePlugin()],
                            });
                            const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
                            const kysely = await provider.useFactory(host);
                            try {
                                const repository = new InfraBillingNodeRepository(
                                    host,
                                    new TxKyselyService(kysely),
                                    new InfraBillingNodeConverter(),
                                );
                                if (kind === 'summary') {
                                    await tx.$executeRaw`INSERT INTO infra_billing_nodes (uuid, next_billing_at) VALUES
                                    (${PROVIDER_UUID}::uuid, TIMESTAMP '2026-02-28 23:59:00'),
                                    (${PROVIDER_UUID}::uuid, TIMESTAMP '2026-03-01 00:01:00'),
                                    (${PROVIDER_UUID}::uuid, TIMESTAMP '2026-03-31 23:59:00'),
                                    (${PROVIDER_UUID}::uuid, TIMESTAMP '2026-04-01 00:01:00')`;
                                    await tx.$executeRaw`INSERT INTO infra_billing_history VALUES
                                    (1, TIMESTAMP '2026-02-28 23:59:00'),
                                    (10, TIMESTAMP '2026-03-01 00:01:00'),
                                    (20, TIMESTAMP '2026-03-31 23:59:00'),
                                    (100, TIMESTAMP '2026-04-01 00:01:00')`;
                                    assert.deepEqual(await repository.getInfraSummary(), {
                                        upcomingNodesCount: now.startsWith('2026-03-01') ? 2 : 1,
                                        currentMonthPayments: 30,
                                        totalSpent: 131,
                                    });
                                    return;
                                }
                                const current = new Date(now);
                                for (const [type, offset] of Object.entries(offsets)) {
                                    await tx.$executeRaw`DELETE FROM infra_billing_nodes`;
                                    const start = new Date(
                                        Date.UTC(
                                            current.getUTCFullYear(),
                                            current.getUTCMonth(),
                                            current.getUTCDate() + offset,
                                        ),
                                    );
                                    const nextDay = new Date(
                                        Date.UTC(
                                            current.getUTCFullYear(),
                                            current.getUTCMonth(),
                                            current.getUTCDate() + offset + 1,
                                        ),
                                    );
                                    const lastMillisecond = new Date(nextDay.getTime() - 1);
                                    const before = new Date(start.getTime() - 1);
                                    await tx.$executeRaw`INSERT INTO infra_billing_nodes (provider_uuid, name, next_billing_at) VALUES
                                    (${PROVIDER_UUID}::uuid, 'before', (${before}::timestamptz AT TIME ZONE 'UTC')),
                                    (${PROVIDER_UUID}::uuid, 'start', (${start}::timestamptz AT TIME ZONE 'UTC')),
                                    (${PROVIDER_UUID}::uuid, 'last', (${lastMillisecond}::timestamptz AT TIME ZONE 'UTC')),
                                    (${PROVIDER_UUID}::uuid, 'after', (${nextDay}::timestamptz AT TIME ZONE 'UTC'))`;
                                    const result = await repository.getNotificationsByType(type);
                                    assert.deepEqual(
                                        result.map((node) => node.nodeName),
                                        ['start', 'last'],
                                        type,
                                    );
                                }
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
}

test('billing notifications cron uses the same UTC calendar as billing reports', () => {
    const options = Reflect.getMetadata(
        SCHEDULE_CRON_OPTIONS,
        InfraBillingNodesNotificationsTask.prototype.handleCron,
    );
    assert.equal(options.timeZone, 'UTC');
});
