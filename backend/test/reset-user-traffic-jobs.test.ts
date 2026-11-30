import type { UsersRepository } from '../src/modules/users/repositories/users.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { UsersQueuesService } from '../src/queue/_users';
import type { PushFromRedisQueueService } from '../src/queue/push-from-redis/push-from-redis.service';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus } from '@nestjs/cqrs';

import { ERRORS, EVENTS, RESET_PERIODS } from '../libs/contract/constants';
import { ok } from '../src/common/types';
import { BatchResetLimitedUsersTrafficCommand } from '../src/modules/users/commands/batch-reset-limited-users-traffic';
import { BatchResetLimitedUsersTrafficHandler } from '../src/modules/users/commands/batch-reset-limited-users-traffic/batch-reset-limited-users-traffic.handler';
import { BatchResetUserTrafficCommand } from '../src/modules/users/commands/batch-reset-user-traffic';
import { BatchResetUserTrafficHandler } from '../src/modules/users/commands/batch-reset-user-traffic/batch-reset-user-traffic.handler';
import { USERS_JOB_NAMES } from '../src/queue/_users/constants/users-job-name.constant';
import { ResetUserTrafficQueueProcessor } from '../src/queue/_users/processors/reset-user-traffic.processor';

const DRAIN_ATTEMPTS = 10;
const DRAIN_INTERVAL_MS = 1_400;
const RESET_JOBS = [
    USERS_JOB_NAMES.RESET_DAILY_USER_TRAFFIC,
    USERS_JOB_NAMES.RESET_WEEKLY_USER_TRAFFIC,
    USERS_JOB_NAMES.RESET_MONTHLY_USER_TRAFFIC,
    USERS_JOB_NAMES.RESET_MONTHLY_ROLLING_USER_TRAFFIC,
    USERS_JOB_NAMES.RESET_NO_RESET_USER_TRAFFIC,
    USERS_JOB_NAMES.RESET_ALL_USER_TRAFFIC,
];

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

function createProcessor(context: TestContext, failureStage?: 'traffic' | 'limited' | 'events') {
    context.mock.method(Logger.prototype, 'log', () => undefined);
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const failure = new Error('Reset persistence unavailable');
    const users = [{ id: 1n }];
    const resetUserTraffic = context.mock.fn(async () => {
        if (failureStage === 'traffic') throw failure;
    });
    const resetLimitedUserTraffic = context.mock.fn(async () => {
        if (failureStage === 'limited') throw failure;
        return users;
    });
    const repository = { resetUserTraffic, resetLimitedUserTraffic } as unknown as UsersRepository;
    const regular = new BatchResetUserTrafficHandler(repository);
    const limited = new BatchResetLimitedUsersTrafficHandler(repository);
    const execute = context.mock.fn(async (command: unknown) => {
        if (command instanceof BatchResetUserTrafficCommand) return regular.execute(command);
        assert.ok(command instanceof BatchResetLimitedUsersTrafficCommand);
        return limited.execute(command);
    });
    const resume = context.mock.fn(async () => undefined);
    const queue = {
        name: 'test-queue',
        pause: async () => undefined,
        resume,
        getActiveCount: async () => 0,
    };
    const startAllNodes = context.mock.fn(async () => undefined);
    const fireUserEventBulk = context.mock.fn(async () => {
        if (failureStage === 'events') throw failure;
    });
    const processor = new ResetUserTrafficQueueProcessor(
        { execute } as unknown as CommandBus,
        {
            startAllNodes,
            startAllNodesWithoutDeduplication: startAllNodes,
        } as unknown as NodesQueuesService,
        {
            queues: { updateUsersUsage: queue },
            fireUserEventBulk,
        } as unknown as UsersQueuesService,
        { queue } as unknown as PushFromRedisQueueService,
    );
    return {
        processor,
        execute,
        resume,
        startAllNodes,
        fireUserEventBulk,
        resetUserTraffic,
        resetLimitedUserTraffic,
        users,
        failure,
    };
}

for (const name of RESET_JOBS) {
    for (const failureStage of ['traffic', 'limited', 'events'] as const) {
        test(`${name} fails and resumes queues after a ${failureStage} failure`, async (context) => {
            const fixture = createProcessor(context, failureStage);
            const expected =
                failureStage === 'limited' ? ERRORS.UPDATE_USER_ERROR : fixture.failure;
            await assert.rejects(fixture.processor.process({ name } as Job), {
                message: expected.message,
            });
            assert.equal(fixture.resetUserTraffic.mock.callCount(), 1);
            assert.equal(
                fixture.resetLimitedUserTraffic.mock.callCount(),
                failureStage === 'traffic' ? 0 : 1,
            );
            assert.equal(
                fixture.fireUserEventBulk.mock.callCount(),
                failureStage === 'events' ? 1 : 0,
            );
            assert.equal(fixture.startAllNodes.mock.callCount(), 0);
            assert.equal(fixture.resume.mock.callCount(), 2);
        });
    }
}

test('daily traffic reset keeps the successful strategy and enabled user events', async (context) => {
    const fixture = createProcessor(context);
    await fixture.processor.process({ name: USERS_JOB_NAMES.RESET_DAILY_USER_TRAFFIC } as Job);
    assert.equal(fixture.execute.mock.callCount(), 2);
    for (const call of fixture.execute.mock.calls) {
        assert.equal(
            (call.arguments[0] as BatchResetUserTrafficCommand).strategy,
            RESET_PERIODS.DAY,
        );
    }
    assert.deepEqual(fixture.fireUserEventBulk.mock.calls[0].arguments, [
        { users: fixture.users, userEvent: EVENTS.USER.ENABLED },
    ]);
    assert.equal(fixture.resume.mock.callCount(), 2);
});

test('reset all traffic processes each strategy once and then synchronizes nodes', async (context) => {
    const fixture = createProcessor(context);
    await fixture.processor.process({ name: USERS_JOB_NAMES.RESET_ALL_USER_TRAFFIC } as Job);
    assert.equal(fixture.resetUserTraffic.mock.callCount(), 5);
    assert.equal(fixture.resetLimitedUserTraffic.mock.callCount(), 5);
    assert.equal(fixture.fireUserEventBulk.mock.callCount(), 5);
    assert.equal(fixture.startAllNodes.mock.callCount(), 1);
    assert.equal(fixture.resume.mock.callCount(), 2);
});
