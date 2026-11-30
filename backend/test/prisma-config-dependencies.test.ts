import { loadConfigFromFile } from '@prisma/config';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const DEPENDENCY_TIMEOUT_MS = 5_000;
const PRISMA_DEPENDENCY_REQUIRE = `
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');
    const fromPrisma = createRequire(require.resolve('@prisma/config'));
`;

test('Prisma config merging handles cycles without exhausting the JavaScript stack', () => {
    const result = spawnSync(
        process.execPath,
        [
            '-e',
            PRISMA_DEPENDENCY_REQUIRE +
                `
        const { deepmerge } = fromPrisma('deepmerge-ts');
        assert.deepEqual(
            deepmerge({ migrations: { path: 'migrations' } }, { migrations: { seed: 'seed.js' } }),
            { migrations: { path: 'migrations', seed: 'seed.js' } },
        );
        const left = {};
        const right = {};
        left.self = left;
        right.self = right;
        let exhausted = false;
        try { deepmerge(left, right); }
        catch (error) { exhausted = error instanceof RangeError; }
        assert.equal(exhausted, false, 'Recursive config objects must not exhaust the stack');
    `,
        ],
        { encoding: 'utf8', timeout: DEPENDENCY_TIMEOUT_MS, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('Prisma Effect dependency validates hostile template literals in bounded time', () => {
    const result = spawnSync(
        process.execPath,
        [
            '-e',
            PRISMA_DEPENDENCY_REQUIRE +
                `
        const { Schema } = fromPrisma('effect');
        const template = Schema.TemplateLiteral(Schema.String, ':', Schema.String, ':', Schema.String, 'X');
        assert.equal(Schema.is(template)('one:two:threeX'), true);
        assert.equal(Schema.is(template)(':'.repeat(10_000)), false);
    `,
        ],
        { encoding: 'utf8', timeout: DEPENDENCY_TIMEOUT_MS, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('patched Prisma config dependencies preserve the project schema and migration settings', async () => {
    const loaded = await loadConfigFromFile({
        configRoot: process.cwd(),
        configFile: 'prisma.config.ts',
    });
    assert.equal(loaded.error, undefined);
    assert.ok(loaded.config);
    assert.equal(loaded.config.schema, path.resolve('prisma/schema.prisma'));
    assert.equal(loaded.config.migrations?.path, path.resolve('prisma/migrations'));
    assert.equal(loaded.config.migrations?.seed, 'node dist/seed.js');
});
