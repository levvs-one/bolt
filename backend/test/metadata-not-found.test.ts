import type { TransactionHost } from '@nestjs-cls/transactional';
import type { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

import { PrismaClient } from '@prisma/client';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { QueryBus } from '@nestjs/cqrs';

import { ERRORS } from '../libs/contract/constants';
import { fail, ok } from '../src/common/types';
import { NodeMetadataConverter, UserMetadataConverter } from '../src/modules/metadata/converters';
import { MetadataService } from '../src/modules/metadata/metadata.service';
import { NodeMetadataRepository } from '../src/modules/metadata/repositories/node-metadata.repository';
import { UserMetadataRepository } from '../src/modules/metadata/repositories/user-metadata.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;

for (const kind of ['user', 'node']) {
    for (const exists of [false, true]) {
        test(
            `metadata upsert for ${kind} ${exists ? 'preserves create and update' : 'returns not found after its parent disappears'}`,
            { skip: !databaseUrl },
            async (context) => {
                context.mock.method(Logger.prototype, 'error', () => undefined);
                const isolatedUrl = new URL(databaseUrl!);
                assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
                isolatedUrl.searchParams.set('schema', 'pg_temp');
                const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
                try {
                    await prisma.$transaction(async (tx) => {
                        await tx.$executeRaw`CREATE TEMP TABLE users (id bigint PRIMARY KEY) ON COMMIT DROP`;
                        await tx.$executeRaw`CREATE TEMP TABLE nodes (id bigint PRIMARY KEY) ON COMMIT DROP`;
                        await tx.$executeRaw`CREATE TEMP TABLE user_meta (user_id bigint PRIMARY KEY REFERENCES users(id), metadata jsonb NOT NULL) ON COMMIT DROP`;
                        await tx.$executeRaw`CREATE TEMP TABLE node_meta (node_id bigint PRIMARY KEY REFERENCES nodes(id), metadata jsonb NOT NULL) ON COMMIT DROP`;
                        if (exists) {
                            await tx.$executeRaw`INSERT INTO users VALUES (1)`;
                            await tx.$executeRaw`INSERT INTO nodes VALUES (1)`;
                        }
                        const host = {
                            tx,
                        } as unknown as TransactionHost<TransactionalAdapterPrisma>;
                        const service = new MetadataService(
                            new UserMetadataRepository(host, new UserMetadataConverter()),
                            new NodeMetadataRepository(host, new NodeMetadataConverter()),
                            { execute: async () => ok(1n) } as unknown as QueryBus,
                        );
                        for (const metadata of [
                            { version: 1 },
                            { version: 2, nested: { value: 'updated' } },
                        ]) {
                            const result =
                                kind === 'user'
                                    ? await service.upsertUserMetadata(1, metadata)
                                    : await service.upsertNodeMetadata('node-uuid', metadata);
                            if (!exists) {
                                assert.deepEqual(
                                    result,
                                    fail(
                                        kind === 'user'
                                            ? ERRORS.USER_NOT_FOUND
                                            : ERRORS.NODE_NOT_FOUND,
                                    ),
                                );
                                return;
                            }
                            assert.ok(result.isOk);
                            assert.deepEqual(result.response.metadata, metadata);
                        }
                    });
                } finally {
                    await prisma.$disconnect();
                }
            },
        );
    }
}
