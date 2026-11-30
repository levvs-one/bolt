import type { DB } from '../prisma/generated/types';
import type { NodesSystemCacheService } from '../src/modules/nodes/nodes-system-cache.service';
import type { NodesQueuesService } from '../src/queue/_nodes';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaClient } from '@prisma/client';
import { CamelCasePlugin, Kysely } from 'kysely';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Logger, type FactoryProvider } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { NodesEntity } from '../src/modules/nodes/entities';
import { NodesConverter } from '../src/modules/nodes/nodes.converter';
import { NodesService } from '../src/modules/nodes/nodes.service';
import { NodesRepository } from '../src/modules/nodes/repositories/nodes.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const PROFILE_UUID = '303b51c2-1d82-4d29-8862-9d3be97edaf0';
const INBOUND_UUID = 'd1557cd2-617f-43cf-9ba0-aaf457b514ea';
const OTHER_INBOUND_UUID = '921f85e4-89ea-4623-94a1-bd510fb8ba26';
const MISSING_INBOUND_UUID = '11111111-1111-4111-8111-111111111111';

for (const scenario of [
    'missing inbound',
    'missing node',
    'valid',
    'duplicate inbounds',
] as const) {
    test(
        `bulk profile modification commits all nodes together: ${scenario}`,
        { skip: !databaseUrl },
        async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            await withNodeTables(async (prisma, repository) => {
                for (const name of ['first', 'second']) {
                    await prisma.nodes.create({
                        data: {
                            name,
                            address: `${name}.example`,
                            activeConfigProfileUuid: PROFILE_UUID,
                            configProfileInboundsToNodes: {
                                createMany: { data: [{ configProfileInboundUuid: INBOUND_UUID }] },
                            },
                        },
                    });
                }
                const originalNodes = await prisma.nodes.findMany({ orderBy: { uuid: 'asc' } });
                const originalBindings = await prisma.configProfileInboundsToNodes.findMany({
                    orderBy: { nodeUuid: 'asc' },
                });
                const startAllNodesByProfile = context.mock.fn(async () => undefined);
                const selectedInbounds =
                    scenario === 'missing inbound'
                        ? [MISSING_INBOUND_UUID]
                        : scenario === 'duplicate inbounds'
                          ? [OTHER_INBOUND_UUID, OTHER_INBOUND_UUID]
                          : [OTHER_INBOUND_UUID];
                const nextProfileUuid = randomUUID();
                const service = new NodesService(
                    repository,
                    new EventEmitter2(),
                    { startAllNodesByProfile } as unknown as NodesQueuesService,
                    {
                        execute: async () => ({
                            isOk: true,
                            response: { inbounds: selectedInbounds.map((uuid) => ({ uuid })) },
                        }),
                    } as unknown as QueryBus,
                    {} as CommandBus,
                    {} as NodesSystemCacheService,
                );
                const result = await service.profileModification({
                    uuids: [
                        ...originalNodes.map(({ uuid }) => uuid),
                        ...(scenario === 'missing node' ? [randomUUID()] : []),
                    ],
                    configProfile: {
                        activeConfigProfileUuid: nextProfileUuid,
                        activeInbounds: selectedInbounds,
                    },
                });
                if (scenario.startsWith('missing')) {
                    assert.equal(result.isOk, false);
                    assert.deepEqual(
                        await prisma.nodes.findMany({ orderBy: { uuid: 'asc' } }),
                        originalNodes,
                    );
                    assert.deepEqual(
                        await prisma.configProfileInboundsToNodes.findMany({
                            orderBy: { nodeUuid: 'asc' },
                        }),
                        originalBindings,
                    );
                    assert.equal(startAllNodesByProfile.mock.callCount(), 0);
                    return;
                }
                assert.equal(result.isOk, true);
                assert.equal(
                    await prisma.nodes.count({
                        where: { activeConfigProfileUuid: nextProfileUuid },
                    }),
                    originalNodes.length,
                );
                assert.equal(
                    await prisma.configProfileInboundsToNodes.count({
                        where: { configProfileInboundUuid: OTHER_INBOUND_UUID },
                    }),
                    originalNodes.length,
                );
                assert.equal(
                    await prisma.configProfileInboundsToNodes.count(),
                    originalNodes.length,
                );
                assert.equal(startAllNodesByProfile.mock.callCount(), 1);
            });
        },
    );
}

for (const action of ['create', 'update'] as const) {
    test(
        `node service ${action} rolls back a failed inbound binding`,
        { skip: !databaseUrl },
        async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            await withNodeTables(async (prisma, repository) => {
                const existing =
                    action === 'update'
                        ? await prisma.nodes.create({
                              data: {
                                  name: 'Original node',
                                  address: 'node.example',
                                  activeConfigProfileUuid: PROFILE_UUID,
                                  configProfileInboundsToNodes: {
                                      createMany: {
                                          data: [{ configProfileInboundUuid: INBOUND_UUID }],
                                      },
                                  },
                              },
                          })
                        : null;
                const startNode = context.mock.fn(async () => undefined);
                const service = new NodesService(
                    repository,
                    new EventEmitter2(),
                    { startNode } as unknown as NodesQueuesService,
                    {
                        execute: async () => ({
                            isOk: true,
                            response: { inbounds: [{ uuid: MISSING_INBOUND_UUID }] },
                        }),
                    } as unknown as QueryBus,
                    {} as CommandBus,
                    {} as NodesSystemCacheService,
                );
                const configProfile = {
                    activeConfigProfileUuid: PROFILE_UUID,
                    activeInbounds: [MISSING_INBOUND_UUID],
                };
                const result = existing
                    ? await service.updateNode({
                          uuid: existing.uuid,
                          name: 'Updated node',
                          configProfile,
                      })
                    : await service.createNode({
                          name: 'Rejected node',
                          address: 'node.example',
                          countryCode: 'XX',
                          isTrafficTrackingActive: false,
                          configProfile,
                      });
                assert.equal(result.isOk, false);
                assert.equal(startNode.mock.callCount(), 0);
                if (!existing) {
                    assert.equal(await prisma.nodes.count(), 0);
                    return;
                }
                assert.deepEqual(
                    await prisma.nodes.findUniqueOrThrow({ where: { uuid: existing.uuid } }),
                    existing,
                );
                assert.equal(
                    (await repository.findByUUID(existing.uuid))!.activeInbounds[0]?.uuid,
                    INBOUND_UUID,
                );
            });
        },
    );
}

async function withNodeTables(
    run: (prisma: PrismaClient, repository: NodesRepository) => Promise<void>,
) {
    const isolatedUrl = new URL(databaseUrl!);
    assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
    const schemaName = `codex_node_${randomUUID().replaceAll('-', '')}`;
    isolatedUrl.searchParams.set('schema', schemaName);
    const rootPrisma = new PrismaClient({ datasourceUrl: databaseUrl });
    const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
    const module = NestJsPrismaKyselyModule.forRoot({ plugins: [new CamelCasePlugin()] });
    const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
    const rootKysely = await provider.useFactory({ tx: rootPrisma });
    const adapter = new TransactionalAdapterPrisma({ prismaInjectionToken: PrismaClient });
    const transactionHost = new TransactionHost<TransactionalAdapterPrisma>({
        ...adapter.optionsFactory(prisma),
        connectionName: schemaName,
        enableTransactionProxy: false,
        defaultTxOptions: {},
    });
    const kysely = await provider.useFactory(transactionHost);
    let schemaCreated = false;
    try {
        await rootKysely.schema.createSchema(schemaName).execute();
        schemaCreated = true;
        await prisma.$executeRaw`CREATE TABLE nodes (
            id bigserial UNIQUE, uuid uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            name text UNIQUE NOT NULL, address text UNIQUE NOT NULL, port integer, proxy_url text,
            active_config_profile_uuid uuid, active_plugin_uuid uuid, provider_uuid uuid,
            is_connected boolean NOT NULL DEFAULT false, is_connecting boolean NOT NULL DEFAULT false,
            is_disabled boolean NOT NULL DEFAULT false, last_status_change timestamp,
            last_status_message text, note text, consumption_multiplier bigint NOT NULL DEFAULT 1000000000,
            node_consumption_multiplier bigint NOT NULL DEFAULT 1000000000,
            is_traffic_tracking_active boolean NOT NULL DEFAULT false,
            traffic_reset_day integer DEFAULT 1, traffic_limit_bytes bigint DEFAULT 0,
            traffic_used_bytes bigint DEFAULT 0, notify_percent integer DEFAULT 0,
            ips jsonb NOT NULL DEFAULT '[]', view_position serial, country_code text NOT NULL DEFAULT 'XX',
            tags text[] NOT NULL DEFAULT '{}', integration_uuids uuid[] NOT NULL DEFAULT '{}',
            created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`;
        await prisma.$executeRaw`CREATE TABLE config_profile_inbounds (
            uuid uuid PRIMARY KEY, profile_uuid uuid NOT NULL, tag text NOT NULL, type text NOT NULL,
            network text, security text, port integer, raw_inbound jsonb
        )`;
        await prisma.$executeRaw`CREATE TABLE config_profile_inbounds_to_nodes (
            config_profile_inbound_uuid uuid REFERENCES config_profile_inbounds(uuid),
            node_uuid uuid REFERENCES nodes(uuid), PRIMARY KEY (config_profile_inbound_uuid, node_uuid)
        )`;
        await prisma.$executeRaw`CREATE TABLE infra_providers (
            uuid uuid PRIMARY KEY, name text NOT NULL, favicon_link text, login_url text,
            created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`;
        for (const [uuid, tag] of [
            [INBOUND_UUID, 'first'],
            [OTHER_INBOUND_UUID, 'second'],
        ]) {
            await prisma.configProfileInbounds.create({
                data: { uuid, profileUuid: PROFILE_UUID, tag, type: 'vless' },
            });
        }
        assert.equal(await prisma.nodes.count(), 0);
        await run(
            prisma,
            new NodesRepository(transactionHost, new TxKyselyService(kysely), new NodesConverter()),
        );
    } finally {
        try {
            await kysely.destroy();
            await prisma.$disconnect();
            if (schemaCreated) {
                assert.match(schemaName, /^codex_node_[a-f0-9]{32}$/);
                await rootKysely.schema.dropSchema(schemaName).cascade().execute();
            }
        } finally {
            await rootKysely.destroy();
            await rootPrisma.$disconnect();
        }
    }
}

for (const inbounds of [[], [INBOUND_UUID], [INBOUND_UUID, INBOUND_UUID]]) {
    test(
        `node creation commits ${inbounds.length} selected inbounds and returns their resolved values`,
        { skip: !databaseUrl },
        async () => {
            await withNodeTables(async (prisma, repository) => {
                const result = await repository.create(
                    new NodesEntity({
                        name: 'Created node',
                        address: 'node.example',
                        activeConfigProfileUuid: PROFILE_UUID,
                    }),
                    inbounds,
                );
                assert.deepEqual(
                    result.activeInbounds.map(({ uuid }) => uuid),
                    [...new Set(inbounds)],
                );
                assert.equal(await prisma.nodes.count(), 1);
                assert.equal(
                    await prisma.configProfileInboundsToNodes.count(),
                    new Set(inbounds).size,
                );
            });
        },
    );
}

test(
    'node creation rolls back its row when binding an inbound fails',
    { skip: !databaseUrl },
    async () => {
        await withNodeTables(async (prisma, repository) => {
            await assert.rejects(
                repository.create(
                    new NodesEntity({
                        name: 'Rejected node',
                        address: 'node.example',
                        activeConfigProfileUuid: PROFILE_UUID,
                    }),
                    [MISSING_INBOUND_UUID],
                ),
            );
            assert.equal(await prisma.nodes.count(), 0);
            assert.equal(await prisma.configProfileInboundsToNodes.count(), 0);
        });
    },
);

for (const inbounds of [
    undefined,
    [],
    [OTHER_INBOUND_UUID],
    [INBOUND_UUID, INBOUND_UUID],
    [MISSING_INBOUND_UUID],
]) {
    test(
        `node updates preserve atomic fields and bindings with ${JSON.stringify(inbounds)}`,
        { skip: !databaseUrl },
        async () => {
            await withNodeTables(async (prisma, repository) => {
                const node = await prisma.nodes.create({
                    data: {
                        name: 'Original node',
                        address: 'node.example',
                        activeConfigProfileUuid: PROFILE_UUID,
                        configProfileInboundsToNodes: {
                            createMany: { data: [{ configProfileInboundUuid: INBOUND_UUID }] },
                        },
                    },
                });
                const update = repository.update(
                    { uuid: node.uuid, name: 'Updated node' },
                    inbounds,
                );
                if (inbounds?.includes(MISSING_INBOUND_UUID)) {
                    await assert.rejects(update);
                    assert.deepEqual(
                        await prisma.nodes.findUniqueOrThrow({ where: { uuid: node.uuid } }),
                        node,
                    );
                    assert.equal(
                        (await repository.findByUUID(node.uuid))!.activeInbounds[0].uuid,
                        INBOUND_UUID,
                    );
                    return;
                }
                const result = await update;
                assert.equal(result.name, 'Updated node');
                assert.deepEqual(
                    result.activeInbounds.map(({ uuid }) => uuid),
                    [...new Set(inbounds ?? [INBOUND_UUID])],
                );
                assert.equal(
                    await prisma.configProfileInboundsToNodes.count(),
                    new Set(inbounds ?? [INBOUND_UUID]).size,
                );
            });
        },
    );
}
