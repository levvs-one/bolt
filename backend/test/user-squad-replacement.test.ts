import type { DB } from '../prisma/generated/types';
import type { TypedConfigService } from '../src/common/config/app-config';
import type { SumiUsersRepository } from '../src/modules/sumi/sumi-users.repository';
import type { UsersQueuesService } from '../src/queue/_users';

import { NestJsPrismaKyselyModule } from '@kastov/nestjs-prisma-kysely';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaClient } from '@prisma/client';
import { CamelCasePlugin, Kysely } from 'kysely';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { Logger, type FactoryProvider } from '@nestjs/common';
import type { EventBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { ERRORS } from '../libs/contract/constants';
import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { fail } from '../src/common/types';
import { AddUsersToNodeEvent } from '../src/modules/nodes/events/add-users-to-node';
import { UsersRepository } from '../src/modules/users/repositories/users.repository';
import { UserConverter } from '../src/modules/users/users.converter';
import { UsersService } from '../src/modules/users/users.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const LOCK_WAIT_TIMEOUT_MS = 2_000;
const LOCK_POLL_INTERVAL_MS = 10;

for (const scenario of [
    'missing squad',
    'replace',
    'clear',
    'duplicates',
    'no users',
    'unknown users',
    'locked users',
] as const) {
    test(
        `bulk squad replacement preserves data and commits before events: ${scenario}`,
        { skip: !databaseUrl },
        async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            const isolatedUrl = new URL(databaseUrl!);
            assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
            const schemaName = `codex_members_${randomUUID().replaceAll('-', '')}`;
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
                await prisma.$executeRaw`CREATE TABLE users (id bigint PRIMARY KEY)`;
                await prisma.$executeRaw`CREATE TABLE internal_squads (uuid uuid PRIMARY KEY)`;
                await prisma.$executeRaw`CREATE TABLE internal_squad_members (
                user_id bigint REFERENCES users(id),
                internal_squad_uuid uuid REFERENCES internal_squads(uuid),
                PRIMARY KEY (internal_squad_uuid, user_id)
            )`;
                const originalSquad = randomUUID();
                const nextSquad = randomUUID();
                await prisma.$executeRaw`INSERT INTO users VALUES (1), (2), (3)`;
                await prisma.$executeRaw`INSERT INTO internal_squads VALUES (${originalSquad}::uuid), (${nextSquad}::uuid)`;
                await prisma.$executeRaw`INSERT INTO internal_squad_members VALUES
                (1, ${originalSquad}::uuid), (2, ${originalSquad}::uuid), (3, ${originalSquad}::uuid)`;
                const repository = new UsersRepository(
                    host,
                    new TxKyselyService(kysely),
                    new UserConverter(),
                );
                const assignments = () =>
                    prisma.internalSquadMembers.findMany({ orderBy: { userId: 'asc' } });
                const original = await assignments();
                const expected = original
                    .map((entry) => ({
                        ...entry,
                        internalSquadUuid: entry.userId === 3n ? originalSquad : nextSquad,
                    }))
                    .filter((entry) => scenario !== 'clear' || entry.userId === 3n);
                const noTargets = scenario === 'no users' || scenario === 'unknown users';
                const publish = mock.fn(async (event: AddUsersToNodeEvent) => {
                    assert.equal(host.isTransactionActive(), false);
                    assert.deepEqual(event.ids, [1n, 2n]);
                    // This read uses a separate connection, so uncommitted assignments are invisible.
                    assert.deepEqual(await assignments(), expected);
                });
                const service = new UsersService(
                    repository,
                    { publish } as unknown as EventBus,
                    new EventEmitter2(),
                    {} as QueryBus,
                    {
                        getOrThrow: (key: string) => (key === 'SHORT_UUID_METHOD' ? 'uuid' : 16),
                    } as unknown as TypedConfigService,
                    {} as UsersQueuesService,
                    {} as SumiUsersRepository,
                );
                const squadIds =
                    scenario === 'clear'
                        ? []
                        : scenario === 'missing squad'
                          ? [randomUUID()]
                          : scenario === 'duplicates'
                            ? [nextSquad, nextSquad.toUpperCase(), nextSquad]
                            : [nextSquad];
                const userIds =
                    scenario === 'no users' ? [] : scenario === 'unknown users' ? [999] : [2, 1, 1];
                let result;
                if (scenario === 'locked users') {
                    const locked = Promise.withResolvers<number>();
                    const release = Promise.withResolvers<void>();
                    const locker = prisma.$transaction(async (transaction) => {
                        await transaction.$queryRaw`SELECT id FROM users WHERE id = 1 FOR NO KEY UPDATE`;
                        const [row] = await transaction.$queryRaw<
                            { pid: number }[]
                        >`SELECT pg_backend_pid() AS pid`;
                        locked.resolve(row.pid);
                        await release.promise;
                    });
                    const pid = await Promise.race([
                        locked.promise,
                        locker.then(() => {
                            throw new Error('Lock transaction ended before acquiring its lock');
                        }),
                    ]);
                    let completed = false;
                    const replacement = service
                        .bulkUpdateUsersInternalSquads(userIds, squadIds)
                        .then((value) => {
                            completed = true;
                            return value;
                        });
                    try {
                        const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
                        let blocked = false;
                        while (!completed && Date.now() < deadline) {
                            const [row] = await rootPrisma.$queryRaw<
                                { blocked: boolean }[]
                            >`SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
                            ) AS blocked`;
                            if (row.blocked) {
                                blocked = true;
                                break;
                            }
                            await delay(LOCK_POLL_INTERVAL_MS);
                        }
                        assert.equal(
                            blocked,
                            true,
                            'replacement must wait for the user lock before deleting memberships',
                        );
                        assert.deepEqual(await assignments(), original);
                    } finally {
                        release.resolve();
                        await locker;
                        result = await replacement;
                    }
                } else {
                    result = await service.bulkUpdateUsersInternalSquads(userIds, squadIds);
                }
                if (scenario === 'missing squad') {
                    assert.deepEqual(result, fail(ERRORS.BULK_ADD_INBOUNDS_TO_USERS_ERROR));
                    assert.deepEqual(await assignments(), original);
                    assert.equal(publish.mock.callCount(), 0);
                } else {
                    assert.equal(result.isOk, true);
                    assert.deepEqual(await assignments(), noTargets ? original : expected);
                    assert.equal(publish.mock.callCount(), noTargets ? 0 : 1);
                }
            } finally {
                try {
                    await kysely.destroy();
                    await prisma.$disconnect();
                    if (schemaCreated) {
                        assert.match(schemaName, /^codex_members_[a-f0-9]{32}$/);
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
