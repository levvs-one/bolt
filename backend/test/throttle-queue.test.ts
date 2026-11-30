import type { Queue } from 'bullmq';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';

import { throttleQueues } from '../src/common/utils/throttle-queue.util';

function createQueue(name: string) {
    let paused = false;
    return {
        name,
        isPaused: () => paused,
        pause: async () => {
            paused = true;
        },
        resume: async () => {
            paused = false;
        },
        getActiveCount: async () => 0,
    };
}

const logger = new Logger('ThrottleQueuesTest');

test('resumes every queue when checking active workers fails', async () => {
    const queue = createQueue('usage');
    const failure = new Error('Worker count unavailable');
    queue.getActiveCount = async () => {
        throw failure;
    };

    await assert.rejects(throttleQueues([queue as unknown as Queue], logger), failure);
    assert.equal(queue.isPaused(), false);
});

test('waits for every pause to settle before rolling back a failed pause', async () => {
    const first = createQueue('usage');
    const second = createQueue('redis');
    const secondPause = second.pause;
    const failure = new Error('Pause unavailable');
    first.pause = async () => {
        throw failure;
    };
    second.pause = async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await secondPause();
    };

    await assert.rejects(throttleQueues([first, second] as unknown as Queue[], logger));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(first.isPaused(), false);
    assert.equal(second.isPaused(), false);
});

test('keeps queues paused until the caller finishes and resumes all of them', async () => {
    const queues = [createQueue('usage'), createQueue('redis')];
    const resume = await throttleQueues(queues as unknown as Queue[], logger);

    assert.ok(queues.every((queue) => queue.isPaused()));
    await resume();
    assert.ok(queues.every((queue) => !queue.isPaused()));
});

test('waits for every resume even when one queue fails to resume', async () => {
    const first = createQueue('usage');
    const second = createQueue('redis');
    const secondResume = second.resume;
    const failure = new Error('Resume unavailable');
    first.resume = async () => {
        throw failure;
    };
    second.resume = async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await secondResume();
    };

    const resume = await throttleQueues([first, second] as unknown as Queue[], logger);
    await assert.rejects(resume(), failure);
    assert.equal(second.isPaused(), false);
});

test('preserves the preparation error when rollback also fails', async () => {
    const queue = createQueue('usage');
    const preparationFailure = new Error('Worker count unavailable');
    const resumeFailure = new Error('Resume unavailable');
    queue.getActiveCount = async () => {
        throw preparationFailure;
    };
    queue.resume = async () => {
        throw resumeFailure;
    };

    await assert.rejects(throttleQueues([queue as unknown as Queue], logger), (error) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [preparationFailure, resumeFailure]);
        return true;
    });
});

test('rejects a drain timeout and resumes queues that still have active workers', async () => {
    const queues = [createQueue('usage'), createQueue('redis')];
    for (const queue of queues) queue.getActiveCount = async () => 1;

    await assert.rejects(throttleQueues(queues as unknown as Queue[], logger, 0), {
        message: /active workers/,
    });
    assert.ok(queues.every((queue) => !queue.isPaused()));
});
