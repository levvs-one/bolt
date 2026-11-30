import type { NodesQueuesService } from '../src/queue/_nodes';
import type { UsersQueuesService } from '../src/queue/_users';
import type { PushFromRedisQueueService } from '../src/queue/push-from-redis/push-from-redis.service';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus } from '@nestjs/cqrs';

import { ok } from '../src/common/types';
import { USERS_JOB_NAMES } from '../src/queue/_users/constants/users-job-name.constant';
import { ResetUserTrafficQueueProcessor } from '../src/queue/_users/processors/reset-user-traffic.processor';

const DRAIN_ATTEMPTS = 10;
const DRAIN_INTERVAL_MS = 1_400;

test('traffic reset fails without changing quotas when workers never drain', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    context.mock.method(Logger.prototype, 'log', () => undefined);
    context.mock.method(Logger.prototype, 'warn', () => undefined);
    const queue = () => ({
        name: 'test-queue',
        pause: context.mock.fn(async () => undefined),
        resume: context.mock.fn(async () => undefined),
        getActiveCount: async () => 1,
    });
    const usage = queue();
    const redis = queue();
    const execute = context.mock.fn(async () => ok([]));
    const processor = new ResetUserTrafficQueueProcessor(
        { execute } as unknown as CommandBus,
        {} as NodesQueuesService,
        { queues: { updateUsersUsage: usage } } as unknown as UsersQueuesService,
        { queue: redis } as unknown as PushFromRedisQueueService,
    );
    const job = { name: USERS_JOB_NAMES.RESET_DAILY_USER_TRAFFIC } as Job;
    const rejected = assert.rejects(processor.process(job), { message: /active workers/ });
    for (let attempt = 0; attempt < DRAIN_ATTEMPTS; attempt++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        context.mock.timers.tick(DRAIN_INTERVAL_MS);
    }
    await rejected;
    assert.equal(execute.mock.callCount(), 0);
    for (const paused of [usage, redis]) {
        assert.equal(paused.pause.mock.callCount(), 1);
        assert.equal(paused.resume.mock.callCount(), 1);
    }
});
