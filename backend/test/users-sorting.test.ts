import type { DB } from '../prisma/generated/types';
import type { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

import {
    CamelCasePlugin,
    DummyDriver,
    Kysely,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
} from 'kysely';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TxKyselyService } from '../src/common/database/tx-kysely.service';
import { UsersRepository } from '../src/modules/users/repositories/users.repository';
import { UserConverter } from '../src/modules/users/users.converter';

function createRepository() {
    const queries: string[] = [];
    const kysely = new Kysely<DB>({
        dialect: {
            createDriver: () => new DummyDriver(),
            createAdapter: () => new PostgresAdapter(),
            createQueryCompiler: () => new PostgresQueryCompiler(),
            createIntrospector: (db) => new PostgresIntrospector(db),
        },
        plugins: [new CamelCasePlugin()],
        log: (event) => {
            queries.push(event.query.sql);
        },
    });
    const repository = new UsersRepository(
        {} as TransactionHost<TransactionalAdapterPrisma>,
        new TxKyselyService(kysely),
        new UserConverter(),
    );
    return { repository, queries, kysely };
}

test('user sorting accepts scalar fields and their qualified names', async () => {
    const { repository, queries, kysely } = createRepository();
    try {
        for (const [id, column] of [
            ['updatedAt', '"users"."updated_at"'],
            ['trafficLimitStrategy', '"users"."traffic_limit_strategy"'],
            ['users.username', '"users"."username"'],
            ['users.id', '"users"."id"'],
            ['userTraffic.usedTrafficBytes', '"user_traffic"."used_traffic_bytes"'],
            ['userTraffic.lastConnectedNodeUuid', '"user_traffic"."last_connected_node_uuid"'],
            ['onlineAt', '"user_traffic"."online_at"'],
        ]) {
            for (const desc of [false, true]) {
                await repository.getAllUsers({ start: 0, size: 10, sorting: [{ id, desc }] });
                assert.ok(
                    queries
                        .at(-1)
                        ?.includes(`order by ${column} ${desc ? 'desc' : 'asc'} nulls last`),
                    `${id}: ${queries.at(-1)}`,
                );
            }
        }
    } finally {
        await kysely.destroy();
    }
});

test('unrecognized user sort fields retain deterministic default ordering', async () => {
    const { repository, queries, kysely } = createRepository();
    try {
        for (const id of [
            'constructor',
            '__proto__',
            'users.username;drop table users',
            'missing',
        ]) {
            await repository.getAllUsers({ start: 0, size: 10, sorting: [{ id, desc: false }] });
            assert.match(queries.at(-1) ?? '', /order by "users"\."id" desc/);
            assert.equal(queries.at(-1)?.includes(id), false);
        }
    } finally {
        await kysely.destroy();
    }
});
