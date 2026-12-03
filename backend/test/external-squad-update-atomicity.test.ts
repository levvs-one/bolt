import type { DB } from '../prisma/generated/types';
import type { RawCacheService } from '../src/common/raw-cache';
import type { SquadsQueueService } from '../src/queue/_squads';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaClient } from '@prisma/client';
import { CamelCasePlugin, Kysely } from 'kysely';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Logger, type FactoryProvider } from '@nestjs/common';

import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { ExternalSquadConverter } from '../src/modules/external-squads/external-squads.converter';
import { ExternalSquadService } from '../src/modules/external-squads/external-squads.service';
import { ExternalSquadRepository } from '../src/modules/external-squads/repositories/external-squad.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;

for (const scenario of ['missing template', 'replace', 'remove', 'keep', 'duplicates'] as const) {
    test(
        `external squad updates persist fields and templates together: ${scenario}`,
        { skip: !databaseUrl },
        async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            const isolatedUrl = new URL(databaseUrl!);
            assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
            const schemaName = `codex_squad_${randomUUID().replaceAll('-', '')}`;
            isolatedUrl.searchParams.set('schema', schemaName);
            const rootPrisma = new PrismaClient({ datasourceUrl: databaseUrl });
            const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
            const module = NestJsPrismaKyselyModule.forRoot({ plugins: [new CamelCasePlugin()] });
            const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
            const rootKysely = await provider.useFactory({ tx: rootPrisma });
            const adapter = new TransactionalAdapterPrisma({ prismaInjectionToken: PrismaClient });
            const host = new TransactionHost<TransactionalAdapterPrisma>({
                ...adapter.optionsFactory(prisma),
                connectionName: schemaName,
                enableTransactionProxy: false,
                defaultTxOptions: {},
            });
            const kysely = await provider.useFactory(host);
            let schemaCreated = false;
            try {
                await rootKysely.schema.createSchema(schemaName).execute();
                schemaCreated = true;
                await prisma.$executeRaw`CREATE TABLE external_squads (
                uuid uuid PRIMARY KEY, view_position serial, name varchar(30) UNIQUE NOT NULL,
                tags text[] NOT NULL DEFAULT '{}', subscription_settings jsonb, host_overrides jsonb,
                response_headers_add jsonb NOT NULL DEFAULT '{}', response_headers_remove text[] NOT NULL DEFAULT '{}',
                hwid_settings jsonb, custom_remarks jsonb, subpage_config_uuid uuid,
                created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
            )`;
                await prisma.$executeRaw`CREATE TABLE subscription_templates (uuid uuid PRIMARY KEY)`;
                await prisma.$executeRaw`CREATE TABLE external_squads_templates (
                external_squad_uuid uuid REFERENCES external_squads(uuid),
                template_uuid uuid REFERENCES subscription_templates(uuid), template_type text,
                PRIMARY KEY (external_squad_uuid, template_type)
            )`;
                await prisma.$executeRaw`CREATE TABLE users (external_squad_uuid uuid)`;
                const uuid = randomUUID();
                const originalTemplate = randomUUID();
                const nextTemplate = randomUUID();
                await prisma.$executeRaw`INSERT INTO subscription_templates VALUES (${originalTemplate}::uuid), (${nextTemplate}::uuid)`;
                await prisma.externalSquads.create({ data: { uuid, name: 'original' } });
                await prisma.externalSquadsTemplates.createMany({
                    data: [
                        {
                            externalSquadUuid: uuid,
                            templateType: 'MIHOMO',
                            templateUuid: originalTemplate,
                        },
                    ],
                });
                const repository = new ExternalSquadRepository(
                    host,
                    new TxKyselyService(kysely),
                    new ExternalSquadConverter(),
                );
                const invalidations: string[] = [];
                const service = new ExternalSquadService(
                    repository,
                    {} as SquadsQueueService,
                    {
                        del: async (key: string) => {
                            assert.equal(host.isTransactionActive(), false);
                            const persisted = await prisma.externalSquads.findUniqueOrThrow({
                                where: { uuid },
                            });
                            assert.equal(persisted.name, 'renamed');
                            invalidations.push(key);
                        },
                    } as unknown as RawCacheService,
                );
                const templates =
                    scenario === 'keep'
                        ? undefined
                        : scenario === 'remove'
                          ? []
                          : [
                                {
                                    templateType: 'MIHOMO' as const,
                                    templateUuid:
                                        scenario === 'missing template'
                                            ? randomUUID()
                                            : nextTemplate,
                                },
                            ];
                if (scenario === 'duplicates')
                    templates!.push({ templateType: 'MIHOMO', templateUuid: originalTemplate });
                const result = await service.updateExternalSquad({
                    uuid,
                    name: 'renamed',
                    templates,
                });
                assert.equal(result.isOk, scenario !== 'missing template');
                const persisted = await prisma.externalSquads.findUniqueOrThrow({
                    where: { uuid },
                });
                const assignments = await prisma.externalSquadsTemplates.findMany({
                    where: { externalSquadUuid: uuid },
                });
                if (scenario === 'missing template') {
                    assert.equal(persisted.name, 'original');
                    assert.deepEqual(
                        assignments.map((entry) => entry.templateUuid),
                        [originalTemplate],
                    );
                    assert.deepEqual(invalidations, []);
                } else {
                    assert.equal(persisted.name, 'renamed');
                    assert.deepEqual(
                        assignments.map((entry) => entry.templateUuid),
                        scenario === 'remove'
                            ? []
                            : [scenario === 'keep' ? originalTemplate : nextTemplate],
                    );
                    assert.equal(invalidations.length, 2);
                }
            } finally {
                await kysely.destroy();
                await prisma.$disconnect();
                try {
                    if (schemaCreated) {
                        assert.match(schemaName, /^codex_squad_[a-f0-9]{32}$/);
                        await rootKysely.schema.dropSchema(schemaName).cascade().execute();
                    }
                } finally {
                    await rootKysely.destroy();
                    await rootPrisma.$disconnect();
                }
            }
        },
    );
}
