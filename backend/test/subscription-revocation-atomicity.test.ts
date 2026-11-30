import type { DB } from '../prisma/generated/types';
import type { TypedConfigService } from '../src/common/config/app-config';
import type { UsersQueuesService } from '../src/queue/_users';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaClient } from '@prisma/client';
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';

import { Logger, type FactoryProvider } from '@nestjs/common';
import type { EventBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS } from '../libs/contract/constants';
import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { fail } from '../src/common/types';
import { sharedUuid } from '../src/modules/sumi/sumi-credentials';
import { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import { BaseUserEntity, UserEntity } from '../src/modules/users/entities';
import { UserTrafficEntity } from '../src/modules/users/entities/user-traffic.entity';
import { UsersRepository } from '../src/modules/users/repositories/users.repository';
import { UserConverter } from '../src/modules/users/users.converter';
import { UsersService } from '../src/modules/users/users.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const ORIGINAL_SEED = '11111111-1111-4111-8111-111111111111';
const ORIGINAL_VLESS = '22222222-2222-4222-8222-222222222222';

for (const scenario of [
    'seed failure',
    'device failure',
    'rotation',
    'passwords only',
    'regular user',
    'missing row',
] as const) {
    test(
        `subscription revocation commits all credentials together: ${scenario}`,
        { skip: !databaseUrl },
        async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            const isolatedUrl = new URL(databaseUrl!);
            assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
            const schemaName = `codex_revoke_${randomUUID().replaceAll('-', '')}`;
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
                await prisma.$executeRaw`CREATE TABLE users (
                id bigint PRIMARY KEY, username text NOT NULL, short_uuid text NOT NULL UNIQUE,
                vless_uuid uuid NOT NULL, trojan_password text NOT NULL, ss_password text NOT NULL,
                status text NOT NULL DEFAULT 'ACTIVE', sub_revoked_at timestamp,
                updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
            )`;
                await prisma.$executeRaw`CREATE TABLE user_sumi (
                user_id bigint PRIMARY KEY REFERENCES users(id), credential_seed uuid NOT NULL,
                metered_limit_bytes bigint NOT NULL DEFAULT 0, metered_used_bytes bigint NOT NULL DEFAULT 0,
                metered_blocked boolean NOT NULL DEFAULT false, personal boolean NOT NULL DEFAULT false,
                title text, announce text, notice text, proxy_extra integer NOT NULL DEFAULT 0,
                created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
            )`;
                await prisma.$executeRaw`CREATE TABLE hwid_user_devices (
                hwid text NOT NULL, user_id bigint NOT NULL REFERENCES users(id),
                PRIMARY KEY (hwid, user_id)
            )`;
                await prisma.$executeRaw`INSERT INTO users
                (id, username, short_uuid, vless_uuid, trojan_password, ss_password)
                VALUES (1, 'alice', 'old-subscription', ${ORIGINAL_VLESS}::uuid, 'old-trojan', 'old-ss')`;
                await prisma.$executeRaw`INSERT INTO hwid_user_devices VALUES ('device', 1)`;
                if (scenario !== 'regular user') {
                    await prisma.userSumi.create({
                        data: { userId: 1n, credentialSeed: ORIGINAL_SEED },
                    });
                }
                if (scenario === 'seed failure') {
                    await sql`ALTER TABLE user_sumi ADD CONSTRAINT reject_rotation
                    CHECK (credential_seed = ${sql.lit(ORIGINAL_SEED)}::uuid)`.execute(kysely);
                }
                if (scenario === 'device failure') {
                    await prisma.$executeRaw`CREATE TABLE held_device (
                    hwid text, user_id bigint,
                    FOREIGN KEY (hwid, user_id) REFERENCES hwid_user_devices(hwid, user_id)
                )`;
                    await prisma.$executeRaw`INSERT INTO held_device VALUES ('device', 1)`;
                }

                const qb = new TxKyselyService(kysely);
                const repository = new UsersRepository(transactionHost, qb, new UserConverter());
                const sumi = new SumiUsersRepository(transactionHost, qb);
                context.mock.method(repository, 'findUniqueByCriteria', async () => {
                    const row = await kysely
                        .selectFrom('users')
                        .selectAll()
                        .where('id', '=', 1n)
                        .executeTakeFirstOrThrow();
                    return new UserEntity(
                        Object.assign(
                            new BaseUserEntity(row),
                            new UserTrafficEntity({
                                id: 1n,
                                usedTrafficBytes: 0n,
                                lifetimeUsedTrafficBytes: 0n,
                            }),
                        ),
                    );
                });
                const publish = mock.fn(() => {
                    assert.equal(transactionHost.isTransactionActive(), false);
                });
                const emit = mock.fn(() => true);
                const service = new UsersService(
                    repository,
                    { publish } as unknown as EventBus,
                    { emit } as unknown as EventEmitter2,
                    {} as QueryBus,
                    {
                        getOrThrow: (key: string) => (key === 'SHORT_UUID_METHOD' ? 'uuid' : 16),
                    } as unknown as TypedConfigService,
                    {} as UsersQueuesService,
                    sumi,
                );
                const originalUser = await kysely
                    .selectFrom('users')
                    .selectAll()
                    .where('id', '=', 1n)
                    .executeTakeFirstOrThrow();
                const originalSumi = await sumi.find(1n);

                if (scenario === 'missing row') {
                    assert.equal(
                        await repository.revokeUserSubscription({
                            id: 2n,
                            shortUuid: randomUUID(),
                            vlessUuid: randomUUID(),
                            trojanPassword: 'new-trojan',
                            ssPassword: 'new-ss',
                            subRevokedAt: new Date(),
                            updatedAt: new Date(),
                        }),
                        false,
                    );
                    assert.deepEqual(
                        await kysely
                            .selectFrom('users')
                            .selectAll()
                            .where('id', '=', 1n)
                            .executeTakeFirstOrThrow(),
                        originalUser,
                    );
                    assert.deepEqual(await sumi.find(1n), originalSumi);
                    return;
                }

                const result = await service.revokeUserSubscription(
                    1,
                    scenario === 'passwords only' ? { revokeOnlyPasswords: true } : undefined,
                );

                const user = await kysely
                    .selectFrom('users')
                    .selectAll()
                    .where('id', '=', 1n)
                    .executeTakeFirstOrThrow();
                const currentSumi = await sumi.find(1n);
                const devices = await prisma.hwidUserDevices.count({ where: { userId: 1n } });
                if (scenario.endsWith('failure')) {
                    assert.deepEqual(result, fail(ERRORS.REVOKE_USER_SUBSCRIPTION_ERROR));
                    assert.deepEqual(user, originalUser);
                    assert.deepEqual(currentSumi, originalSumi);
                    assert.equal(devices, 1);
                    assert.equal(publish.mock.callCount(), 0);
                    assert.equal(emit.mock.callCount(), 0);
                    return;
                }
                assert.equal(result.isOk, true);
                assert.notEqual(user.vlessUuid, ORIGINAL_VLESS);
                assert.notEqual(user.trojanPassword, 'old-trojan');
                assert.notEqual(user.ssPassword, 'old-ss');
                if (scenario === 'passwords only')
                    assert.equal(user.shortUuid, originalUser.shortUuid);
                else assert.notEqual(user.shortUuid, originalUser.shortUuid);
                if (currentSumi) {
                    assert.notEqual(currentSumi.credentialSeed, ORIGINAL_SEED);
                    assert.equal(
                        user.vlessUuid,
                        sharedUuid(currentSumi.credentialSeed, user.username),
                    );
                } else {
                    assert.equal(scenario, 'regular user');
                }
                assert.equal(devices, scenario === 'rotation' ? 0 : 1);
                assert.equal(publish.mock.callCount(), 1);
                assert.equal(emit.mock.callCount(), 1);
            } finally {
                try {
                    await kysely.destroy();
                    await prisma.$disconnect();
                    if (schemaCreated) {
                        assert.match(schemaName, /^codex_revoke_[a-f0-9]{32}$/);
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
