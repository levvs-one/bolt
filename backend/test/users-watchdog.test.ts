import type { TypedConfigService } from '../src/common/config/app-config';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { UsersQueuesService } from '../src/queue/_users/users-queues.service';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { CommandBus, QueryBus } from '@nestjs/cqrs';

import { USERS_JOB_NAMES } from '../src/queue/_users/constants/users-job-name.constant';
import { UsersWatchdogQueueProcessor } from '../src/queue/_users/processors/users-watchdog.processor';

function createProcessor(
    execute: () => Promise<{ isOk: true; response: { id: bigint }[] }>,
    fireUserEventBulk: () => Promise<void>,
) {
    return new UsersWatchdogQueueProcessor(
        {} as QueryBus,
        { execute } as unknown as CommandBus,
        {} as NodesQueuesService,
        { get: () => [50] } as unknown as TypedConfigService,
        { fireUserEventBulk } as unknown as UsersQueuesService,
    );
}

const job = { name: USERS_JOB_NAMES.FIND_USERS_FOR_THRESHOLD_NOTIFICATION } as Job;

test('fails the threshold job after an unexpected query error without looping', async () => {
    const failure = new Error('Command dispatch failed');
    let attempts = 0;
    const execute = mock.fn(async () => {
        if (++attempts <= 2) throw failure;
        return { isOk: true as const, response: [] };
    });
    const fireUserEventBulk = mock.fn(async () => undefined);
    const processor = createProcessor(execute, fireUserEventBulk);

    await assert.rejects(processor.process(job), failure);
    assert.equal(execute.mock.callCount(), 1);
    assert.equal(fireUserEventBulk.mock.callCount(), 0);
});

test('fails the threshold job when notifications cannot be enqueued', async () => {
    const failure = new Error('Notification queue unavailable');
    let attempts = 0;
    const execute = mock.fn(async () => ({
        isOk: true as const,
        response: ++attempts === 1 ? [{ id: 1n }] : [],
    }));
    const fireUserEventBulk = mock.fn(async () => {
        throw failure;
    });
    const processor = createProcessor(execute, fireUserEventBulk);

    await assert.rejects(processor.process(job), failure);
    assert.equal(execute.mock.callCount(), 1);
    assert.equal(fireUserEventBulk.mock.callCount(), 1);
});

test('continues draining successful threshold batches until no users remain', async () => {
    let attempts = 0;
    const execute = mock.fn(async () => ({
        isOk: true as const,
        response: ++attempts <= 2 ? [{ id: BigInt(attempts) }] : [],
    }));
    const fireUserEventBulk = mock.fn(async () => undefined);
    const processor = createProcessor(execute, fireUserEventBulk);

    await processor.process(job);
    assert.equal(execute.mock.callCount(), 3);
    assert.equal(fireUserEventBulk.mock.callCount(), 2);
});
