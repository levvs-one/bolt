import { PrismaClient } from '@prisma/client';
import consola from 'consola';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { migrateSharedLists } from '../prisma/seed/seeders/14_migrate-shared-lists';

const databaseUrl = process.env.TEST_DATABASE_URL;

for (const collision of [false, true]) {
    test(
        `shared-list migration changes only list references${collision ? ' when the target name is occupied' : ''} and remains idempotent`,
        { skip: !databaseUrl },
        async (context) => {
            context.mock.method(consola, 'info', () => undefined);
            context.mock.method(consola, 'warn', () => undefined);
            const isolatedUrl = new URL(databaseUrl!);
            assert.ok(['127.0.0.1', 'localhost'].includes(isolatedUrl.hostname));
            isolatedUrl.searchParams.set('schema', 'pg_temp');
            const prisma = new PrismaClient({ datasourceUrl: isolatedUrl.toString() });
            try {
                await prisma.$transaction(async (transaction) => {
                    await transaction.$executeRaw`CREATE TEMP TABLE shared_lists (
                        name varchar(255) PRIMARY KEY,
                        config jsonb NOT NULL,
                        created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
                    ) ON COMMIT DROP`;
                    await transaction.$executeRaw`CREATE TEMP TABLE node_plugin (
                        uuid uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                        view_position serial NOT NULL,
                        name varchar(255) NOT NULL,
                        tags text[] NOT NULL DEFAULT '{}',
                        plugin_config jsonb NOT NULL,
                        created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
                    ) ON COMMIT DROP`;
                    assert.equal(await transaction.nodePlugin.count(), 0);
                    assert.equal(await transaction.sharedLists.count(), 0);
                    if (collision) {
                        await transaction.sharedLists.create({
                            data: { name: 'torrent_main', config: { type: 'ipList', items: [] } },
                        });
                    }
                    const malformedInline = {
                        name: 'ext:keep-inline',
                        type: 'futureList',
                        items: [],
                    };
                    const original = {
                        sharedLists: [
                            { name: 'ext:torrent', type: 'ipList', items: ['203.0.113.1'] },
                            { name: 'ext:asn', type: 'asList', items: [64512] },
                            malformedInline,
                        ],
                        torrentBlocker: {
                            enabled: true,
                            blockDuration: 3600,
                            includeRuleTags: ['ext:torrent', 'ext:asn'],
                            ignoreLists: { ip: ['ext:torrent', '203.0.113.2'], userId: [1] },
                        },
                        ingressFilter: { enabled: true, blockedIps: ['ext:torrent', 'ext:asn'] },
                        egressFilter: {
                            enabled: true,
                            blockedIps: ['ext:asn'],
                            blockedPorts: [25],
                        },
                        connectionDrop: { enabled: true, whitelistIps: ['ext:torrent'] },
                        customSavedField: { ip: ['ext:torrent'], text: 'ext:asn' },
                    };
                    const pluginUuid = randomUUID();
                    await transaction.nodePlugin.create({
                        data: { uuid: pluginUuid, name: 'main', pluginConfig: original },
                    });

                    const client = transaction as unknown as PrismaClient;
                    await migrateSharedLists(client);
                    await migrateSharedLists(client);

                    const expected = structuredClone(original);
                    const torrentRef = collision ? 'ext:torrent_main_2' : 'ext:torrent_main';
                    expected.sharedLists = [malformedInline];
                    expected.torrentBlocker.ignoreLists.ip[0] = torrentRef;
                    expected.ingressFilter.blockedIps = [torrentRef, 'ext:asn_main'];
                    expected.egressFilter.blockedIps = ['ext:asn_main'];
                    expected.connectionDrop.whitelistIps = [torrentRef];
                    const migrated = await transaction.nodePlugin.findUniqueOrThrow({
                        where: { uuid: pluginUuid },
                    });
                    assert.deepEqual(migrated.pluginConfig, expected);
                    assert.equal(await transaction.sharedLists.count(), collision ? 3 : 2);
                    assert.deepEqual(
                        (
                            await transaction.sharedLists.findUniqueOrThrow({
                                where: { name: 'asn_main' },
                            })
                        ).config,
                        { type: 'asList', items: [64512] },
                    );
                });
            } finally {
                await prisma.$disconnect();
            }
        },
    );
}
