import type { AxiosService } from '../src/common/axios';
import type { RawCacheService } from '../src/common/raw-cache';
import type { SumiSettingsService } from '../src/modules/sumi/sumi-settings.service';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';

import { ok } from '../src/common/types';
import { NODES_JOB_NAMES } from '../src/queue/_nodes/constants';
import { StartAllNodesByProfileQueueProcessor } from '../src/queue/_nodes/processors/start-all-nodes-by-profile.processor';
import { StartAllNodesQueueProcessor } from '../src/queue/_nodes/processors/start-all-nodes.processor';

function createProcessor(failedPauses: number[], failedResumes: number[], queryFails = false) {
    const queryError = new Error('Node lookup failed');
    const queues = [0, 1].map((index) => ({
        pause: mock.fn(async () => {
            if (failedPauses.includes(index)) throw new Error(`pause ${index} failed`);
        }),
        resume: mock.fn(async () => {
            if (failedResumes.includes(index)) throw new Error(`resume ${index} failed`);
        }),
    }));
    const processor = new StartAllNodesByProfileQueueProcessor(
        {} as AxiosService,
        {
            queues: { startNode: queues[0], startAllNodes: queues[1] },
        } as unknown as NodesQueuesService,
        {
            execute: async () => {
                if (queryFails) throw queryError;
                return ok([]);
            },
        } as unknown as QueryBus,
        {} as CommandBus,
        {} as RawCacheService,
        {} as SumiSettingsService,
    );
    const job = {
        name: NODES_JOB_NAMES.START_ALL_BY_PROFILE,
        data: { profileUuid: 'profile-uuid', emitter: 'test' },
    } as Job;
    return { processor, queues, job, queryError };
}

for (const failedPause of [0, 1]) {
    test(`bulk node start resumes both queues after pause ${failedPause} fails`, async (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        const fixture = createProcessor([failedPause], []);
        await assert.rejects(() => fixture.processor.process(fixture.job), /pause/);
        for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 1);
    });
}

for (const failedResumes of [[0], [1], [0, 1]]) {
    test(`bulk node start attempts every resume after queues ${failedResumes.join(',')} fail`, async () => {
        const fixture = createProcessor([], failedResumes);
        await assert.rejects(
            () => fixture.processor.process(fixture.job),
            (error) => {
                assert.ok(error instanceof AggregateError);
                assert.equal(error.errors.length, failedResumes.length);
                return true;
            },
        );
        for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 1);
    });
}

test('bulk node start preserves the original processing failure when queue recovery also fails', async (context) => {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const fixture = createProcessor([], [0], true);
    await assert.rejects(
        () => fixture.processor.process(fixture.job),
        (error) => {
            assert.ok(error instanceof AggregateError);
            assert.equal(error.cause, fixture.queryError);
            return true;
        },
    );
    for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 1);
});

test('bulk node start propagates unexpected lookup failures after recovering queues', async (context) => {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const fixture = createProcessor([], [], true);
    await assert.rejects(() => fixture.processor.process(fixture.job), fixture.queryError);
    for (const queue of fixture.queues) assert.equal(queue.resume.mock.callCount(), 1);
});

test('bulk node start restores both queues after a successful empty batch', async () => {
    const fixture = createProcessor([], []);
    await fixture.processor.process(fixture.job);
    for (const queue of fixture.queues) {
        assert.equal(queue.pause.mock.callCount(), 1);
        assert.equal(queue.resume.mock.callCount(), 1);
    }
});

for (const failure of ['lookup-result', 'lookup-throw', 'enqueue-first', 'enqueue-second', null]) {
    test(`bulk node coordinator reports ${failure ?? 'successful profile grouping'} correctly`, async (context) => {
        context.mock.method(Logger.prototype, 'error', () => undefined);
        context.mock.method(Logger.prototype, 'warn', () => undefined);
        const nodes = [
            { uuid: 'first', activeConfigProfileUuid: 'profile-one' },
            { uuid: 'second', activeConfigProfileUuid: 'profile-one' },
            { uuid: 'third', activeConfigProfileUuid: 'profile-two' },
            { uuid: 'unassigned', activeConfigProfileUuid: null },
        ];
        let enqueuedProfiles = 0;
        const startAllNodesByProfile = mock.fn(async (_payload: unknown) => {
            enqueuedProfiles++;
            if (
                (failure === 'enqueue-first' && enqueuedProfiles === 1) ||
                (failure === 'enqueue-second' && enqueuedProfiles === 2)
            ) {
                throw new Error('Queue unavailable');
            }
        });
        const processor = new StartAllNodesQueueProcessor(
            { startAllNodesByProfile } as unknown as NodesQueuesService,
            {
                execute: async () => {
                    if (failure === 'lookup-throw') throw new Error('Database unavailable');
                    if (failure === 'lookup-result') return { isOk: false };
                    return ok(nodes);
                },
            } as unknown as QueryBus,
        );
        const job = {
            name: NODES_JOB_NAMES.START_ALL_NODES,
            data: { emitter: 'test', force: true },
        } as Job;

        if (failure) {
            await assert.rejects(() => processor.process(job));
            assert.equal(
                enqueuedProfiles,
                failure.startsWith('lookup') ? 0 : failure === 'enqueue-first' ? 1 : 2,
            );
            return;
        }
        await processor.process(job);
        assert.deepEqual(
            startAllNodesByProfile.mock.calls.map((call) => call.arguments[0]),
            ['profile-one', 'profile-two'].map((profileUuid) => ({
                profileUuid,
                emitter: 'StartAllNodesQueueProcessor',
                force: true,
            })),
        );
    });
}
