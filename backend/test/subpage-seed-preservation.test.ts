import { PrismaClient, type Prisma } from '@prisma/client';
import consola from 'consola';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { SUBPAGE_DEFAULT_CONFIG_UUID } from '../libs/subscription-page/constants';
import { SubscriptionPageRawConfigSchema } from '../libs/subscription-page/models';
import { seedSubscriptionPageConfig } from '../prisma/seed/seeders/11_seed-subpage-config';
import { DEFAULT_SUBPAGE_CONFIG } from '../src/modules/subscription-page-configs/constants';

const databaseUrl = process.env.TEST_DATABASE_URL;

async function withConfigTables(run: (transaction: Prisma.TransactionClient) => Promise<void>) {
    const isolatedUrl = new URL(databaseUrl!);
    assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
    isolatedUrl.searchParams.set('schema', 'pg_temp');
    const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
    try {
        await prisma.$transaction(async (transaction) => {
            // Both the JSON and the real deletion side effect stay on this temporary connection.
            await transaction.$executeRaw`CREATE TEMP TABLE subscription_page_config (
                uuid uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                view_position serial NOT NULL,
                name varchar(30) UNIQUE NOT NULL,
                tags text[] NOT NULL DEFAULT '{}',
                config jsonb NOT NULL,
                created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
            ) ON COMMIT DROP`;
            await transaction.$executeRaw`CREATE TEMP TABLE external_squads (
                uuid uuid PRIMARY KEY,
                subpage_config_uuid uuid REFERENCES subscription_page_config(uuid) ON DELETE SET NULL
            ) ON COMMIT DROP`;
            assert.equal(await transaction.subscriptionPageConfig.count(), 0);
            await run(transaction);
        });
    } finally {
        await prisma.$disconnect();
    }
}

for (const isDefault of [true, false]) {
    test(
        `startup seed preserves an invalid ${isDefault ? 'default' : 'custom'} document and its squad assignment`,
        { skip: !databaseUrl },
        async (context) => {
            const warning = context.mock.method(consola, 'warn', () => undefined);
            await withConfigTables(async (transaction) => {
                if (!isDefault) {
                    await transaction.subscriptionPageConfig.create({
                        data: {
                            uuid: SUBPAGE_DEFAULT_CONFIG_UUID,
                            name: 'Default',
                            config: DEFAULT_SUBPAGE_CONFIG,
                        },
                    });
                }
                const uuid = isDefault ? SUBPAGE_DEFAULT_CONFIG_UUID : randomUUID();
                const legacyConfig = {
                    ...structuredClone(DEFAULT_SUBPAGE_CONFIG),
                    locales: [],
                    customSavedField: 'preserve-me',
                };
                assert.equal(
                    SubscriptionPageRawConfigSchema.safeParse(legacyConfig).success,
                    false,
                );
                const original = await transaction.subscriptionPageConfig.create({
                    data: {
                        uuid,
                        name: 'Saved custom settings',
                        tags: ['KEEP'],
                        config: legacyConfig,
                    },
                });
                const squadUuid = randomUUID();
                await transaction.$executeRaw`INSERT INTO external_squads VALUES (${squadUuid}::uuid, ${uuid}::uuid)`;

                await seedSubscriptionPageConfig(transaction as unknown as PrismaClient);
                await seedSubscriptionPageConfig(transaction as unknown as PrismaClient);

                const [squad] = await transaction.$queryRaw<{ configUuid: string | null }[]>`
                SELECT subpage_config_uuid AS "configUuid" FROM external_squads WHERE uuid = ${squadUuid}::uuid
            `;
                assert.equal(squad.configUuid, uuid);
                const preserved = await transaction.subscriptionPageConfig.findUniqueOrThrow({
                    where: { uuid },
                });
                assert.deepEqual(preserved.config, original.config);
                assert.equal(preserved.name, original.name);
                assert.deepEqual(preserved.tags, original.tags);
                assert.ok(warning.mock.callCount() >= 2);
            });
        },
    );
}

test(
    'startup seed creates a missing default and keeps valid configs assigned',
    { skip: !databaseUrl },
    async () => {
        await withConfigTables(async (transaction) => {
            await seedSubscriptionPageConfig(transaction as unknown as PrismaClient);
            const created = await transaction.subscriptionPageConfig.findUniqueOrThrow({
                where: { uuid: SUBPAGE_DEFAULT_CONFIG_UUID },
            });
            assert.equal(SubscriptionPageRawConfigSchema.safeParse(created.config).success, true);
            await seedSubscriptionPageConfig(transaction as unknown as PrismaClient);
            assert.equal(await transaction.subscriptionPageConfig.count(), 1);
            const valid = await transaction.subscriptionPageConfig.findUniqueOrThrow({
                where: { uuid: created.uuid },
            });
            assert.deepEqual(valid.config, SubscriptionPageRawConfigSchema.parse(created.config));
        });
    },
);
