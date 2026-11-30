import { CronTime } from 'cron';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { getNextTrafficResetAt } from '../src/common/utils/get-next-traffic-reset-at.util';
import { ResetUserTrafficCalendarDayTask } from '../src/scheduler/enqueue/reset-user-traffic-jobs/reset-user-traffic-day/reset-user-traffic-day.task';
import { ResetUserTrafficCalendarMonthRollingTask } from '../src/scheduler/enqueue/reset-user-traffic-jobs/reset-user-traffic-month-rolling/reset-user-traffic-month-rolling.task';
import { ResetUserTrafficCalendarMonthTask } from '../src/scheduler/enqueue/reset-user-traffic-jobs/reset-user-traffic-month/reset-user-traffic-month.task';
import { ResetUserTrafficCalendarWeekTask } from '../src/scheduler/enqueue/reset-user-traffic-jobs/reset-user-traffic-week/reset-user-traffic-week.task';
import { ResetNodeTrafficTask } from '../src/scheduler/tasks/reset-node-traffic/reset-node-traffic.service';

dayjs.extend(utc);

const cases = [
    {
        strategy: 'DAY',
        now: '2026-11-01T00:01:00Z',
        expected: '2026-11-01T00:05:00.000Z',
        task: ResetUserTrafficCalendarDayTask,
    },
    {
        strategy: 'WEEK',
        now: '2026-11-01T23:58:00Z',
        expected: '2026-11-02T00:15:00.000Z',
        task: ResetUserTrafficCalendarWeekTask,
    },
    {
        strategy: 'MONTH',
        now: '2026-11-01T00:10:00Z',
        expected: '2026-11-01T00:20:00.000Z',
        task: ResetUserTrafficCalendarMonthTask,
    },
    {
        strategy: 'MONTH_ROLLING',
        now: '2026-02-27T20:00:00Z',
        expected: '2026-02-28T00:10:00.000Z',
        task: ResetUserTrafficCalendarMonthRollingTask,
    },
] as const;

for (const scenario of cases) {
    test(`${scenario.strategy} reset headers match the UTC cron outside the host timezone`, (context) => {
        const previousTimezone = process.env.TZ;
        process.env.TZ = 'Asia/Tokyo';
        context.mock.timers.enable({ apis: ['Date'], now: new Date(scenario.now) });
        try {
            const next = getNextTrafficResetAt(scenario.strategy, new Date('2026-01-31T23:30:00Z'));
            assert.equal(next?.toISOString(), scenario.expected);
            const options = Reflect.getMetadata(
                SCHEDULE_CRON_OPTIONS,
                scenario.task.prototype.handleCron,
            );
            const cron = new CronTime(options.cronTime, options.timeZone);
            assert.equal(cron.sendAt().toJSDate().toISOString(), scenario.expected);
        } finally {
            if (previousTimezone === undefined) delete process.env.TZ;
            else process.env.TZ = previousTimezone;
        }
    });
}

test('node traffic reset uses the UTC calendar day and UTC cron', async (context) => {
    const previousTimezone = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-01T00:50:00Z') });
    try {
        const options = Reflect.getMetadata(
            SCHEDULE_CRON_OPTIONS,
            ResetNodeTrafficTask.prototype.handleCron,
        );
        assert.equal(
            new CronTime(options.cronTime, options.timeZone).sendAt().toJSDate().toISOString(),
            '2026-11-01T01:00:00.000Z',
        );

        process.env.TZ = 'America/Los_Angeles';
        const execute = context.mock.fn(async () => ({ isOk: true }));
        const task = new ResetNodeTrafficTask(
            {
                execute: async () => ({
                    isOk: true,
                    response: [
                        { uuid: 'test-node', isTrafficTrackingActive: true, trafficResetDay: 1 },
                    ],
                }),
            } as unknown as QueryBus,
            { execute } as unknown as CommandBus,
        );
        await task.handleCron();
        assert.equal(execute.mock.callCount(), 1);
    } finally {
        if (previousTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = previousTimezone;
    }
});
