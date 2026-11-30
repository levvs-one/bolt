import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Counter, Gauge } from 'prom-client';

import type { QueryBus } from '@nestjs/cqrs';

import { SyncMetricsTask } from '../src/scheduler/tasks/export-metrics/sync-metrics.task';

function createTask(result: unknown, reject = false) {
    const metrics = [
        ...Array.from(
            { length: 2 },
            (_, index) =>
                new Gauge({
                    name: `test_node_gauge_${index}`,
                    help: 'Node gauge',
                    labelNames: ['node_uuid'],
                    registers: [],
                }),
        ),
        ...Array.from(
            { length: 4 },
            (_, index) =>
                new Counter({
                    name: `test_node_counter_${index}`,
                    help: 'Node counter',
                    labelNames: ['node_uuid'],
                    registers: [],
                }),
        ),
        ...Array.from(
            { length: 13 },
            (_, index) =>
                new Gauge({
                    name: `test_node_gauge_${index + 2}`,
                    help: 'Node gauge',
                    labelNames: ['node_uuid'],
                    registers: [],
                }),
        ),
    ];
    for (const metric of metrics) {
        if (metric instanceof Gauge) {
            metric.set({ node_uuid: 'deleted-node' }, 1);
            metric.set({ node_uuid: 'existing-node' }, 2);
        } else {
            metric.inc({ node_uuid: 'deleted-node' }, 1);
            metric.inc({ node_uuid: 'existing-node' }, 2);
        }
    }
    const queryBus = {
        execute: async () => {
            if (reject) throw new Error('Database unavailable');
            return result;
        },
    } as unknown as QueryBus;
    const args = [...metrics, queryBus] as ConstructorParameters<typeof SyncMetricsTask>;
    return { task: new SyncMetricsTask(...args), metrics };
}

test('removes every stale node series after the last node is deleted', async () => {
    const { task, metrics } = createTask({ isOk: true, response: [] });

    await task.handleCron();
    for (const metric of metrics) {
        assert.deepEqual((await metric.get()).values, []);
    }
});

test('keeps the remaining node series when another node is deleted', async () => {
    const { task, metrics } = createTask({
        isOk: true,
        response: [{ uuid: 'existing-node', name: 'Node', countryCode: 'US', tags: [] }],
    });

    await task.handleCron();
    for (const metric of metrics) {
        assert.deepEqual((await metric.get()).values, [
            { labels: { node_uuid: 'existing-node' }, value: 2 },
        ]);
    }
});

for (const reject of [false, true]) {
    test(`preserves metrics when the node query ${reject ? 'throws' : 'fails'}`, async () => {
        const { task, metrics } = createTask({ isOk: false }, reject);

        await task.handleCron();
        for (const metric of metrics) {
            assert.equal((await metric.get()).values.length, 2);
        }
    });
}
