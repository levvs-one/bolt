import type { DB } from '../prisma/generated/types';
import type { TypedConfigService } from '../src/common/config/app-config';
import type { RawCacheService } from '../src/common/raw-cache';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaClient } from '@prisma/client';
import { CamelCasePlugin, Kysely, sql } from 'kysely';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';

import type { HttpService } from '@nestjs/axios';
import type { FactoryProvider } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { JwtService } from '@nestjs/jwt';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { CreateAdminCommand } from '../src/modules/admin/commands/create-admin';
import { CreateAdminHandler } from '../src/modules/admin/commands/create-admin/create-admin.handler';
import { AdminConverter } from '../src/modules/admin/converters/admin.converter';
import { GetAdminByUsernameQuery } from '../src/modules/admin/queries/get-admin-by-username';
import { AdminRepository } from '../src/modules/admin/repositories/admin.repository';
import { AuthService } from '../src/modules/auth/auth.service';

const databaseUrl = process.env.TEST_DATABASE_URL;

test(
    'concurrent first registrations issue exactly one token even with stale auth status',
    { skip: !databaseUrl },
    async () => {
        const isolatedUrl = new URL(databaseUrl!);
        assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
        const schemaName = `codex_registration_${randomUUID().replaceAll('-', '')}`;
        isolatedUrl.searchParams.set('schema', schemaName);
        const rootPrisma = new PrismaClient({ datasourceUrl: databaseUrl });
        const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
        const module = NestJsPrismaKyselyModule.forRoot({ plugins: [new CamelCasePlugin()] });
        const provider = module.providers![0] as FactoryProvider<Kysely<DB>>;
        const rootKysely = await provider.useFactory({ tx: rootPrisma });
        let schemaCreated = false;

        try {
            await rootKysely.schema.createSchema(schemaName).execute();
            schemaCreated = true;
            await rootKysely.schema
                .withSchema(schemaName)
                .createTable('admin')
                .addColumn('uuid', 'uuid', (column) =>
                    column.primaryKey().defaultTo(sql`gen_random_uuid()`),
                )
                .addColumn('username', 'text', (column) => column.notNull().unique())
                .addColumn('passwordHash', 'text', (column) => column.notNull())
                .addColumn('role', 'text', (column) => column.notNull())
                .addColumn('createdAt', 'timestamp', (column) =>
                    column.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
                )
                .addColumn('updatedAt', 'timestamp', (column) =>
                    column.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
                )
                .execute();
            assert.equal(await prisma.admin.count(), 0);

            const adapter = new TransactionalAdapterPrisma({ prismaInjectionToken: PrismaClient });
            const transactionHost = new TransactionHost<TransactionalAdapterPrisma>({
                ...adapter.optionsFactory(prisma),
                connectionName: schemaName,
                enableTransactionProxy: false,
                defaultTxOptions: {},
            });
            const repository = new AdminRepository(transactionHost, new AdminConverter());
            const createAdmin = new CreateAdminHandler(repository);
            const sign = mock.fn(
                (payload: { username: string }) => `test-token-${payload.username}`,
            );
            const service = new AuthService(
                {} as RawCacheService,
                { sign } as unknown as JwtService,
                {
                    getOrThrow: (key: string) =>
                        key === 'APP_SECRET' ? 'test-registration-secret' : 1,
                } as TypedConfigService,
                {
                    execute: async (query: GetAdminByUsernameQuery) => {
                        const admin = await repository.findFirstByCriteria({
                            username: query.username,
                            role: query.role,
                        });
                        return admin ? ok(admin) : fail(ERRORS.FORBIDDEN);
                    },
                } as unknown as QueryBus,
                {
                    execute: (command: CreateAdminCommand) => createAdmin.execute(command),
                } as unknown as CommandBus,
                new EventEmitter2(),
                {} as HttpService,
            );
            mock.method(service, 'getStatus', async () => ({
                isOk: true,
                response: { isRegisterAllowed: true },
            }));

            const registrations = await Promise.all(
                ['first_admin', 'second_admin'].map((username) =>
                    service.register({ username, password: 'Local_registration_test_password' }),
                ),
            );

            assert.equal(registrations.filter((result) => result.isOk).length, 1);
            assert.equal(await prisma.admin.count(), 1);
            assert.equal(sign.mock.callCount(), 1);
            assert.deepEqual(
                registrations.find((result) => !result.isOk),
                fail(ERRORS.FORBIDDEN),
            );
            assert.deepEqual(
                await service.register({
                    username: 'later_admin',
                    password: 'Local_registration_test_password',
                }),
                fail(ERRORS.FORBIDDEN),
            );
            assert.equal(await prisma.admin.count(), 1);
            assert.equal(sign.mock.callCount(), 1);
        } finally {
            try {
                await prisma.$disconnect();
                if (schemaCreated) {
                    assert.match(schemaName, /^codex_registration_[a-f0-9]{32}$/);
                    await rootKysely.schema.dropSchema(schemaName).cascade().execute();
                }
            } finally {
                await rootKysely.destroy();
                await rootPrisma.$disconnect();
            }
        }
    },
);
