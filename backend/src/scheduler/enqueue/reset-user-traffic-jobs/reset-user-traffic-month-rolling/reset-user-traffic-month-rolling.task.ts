import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { JOBS_INTERVALS, JOBS_TIME_ZONE } from '@scheduler/intervals';

import { UsersQueuesService } from '@queue/_users';

@Injectable()
export class ResetUserTrafficCalendarMonthRollingTask {
    private static readonly CRON_NAME = 'resetUserTrafficCalendarMonthRolling';
    private readonly logger = new Logger(ResetUserTrafficCalendarMonthRollingTask.name);

    constructor(private readonly usersQueuesService: UsersQueuesService) {}

    @Cron(JOBS_INTERVALS.RESET_USER_TRAFFIC.MONTHLY_ROLLING, {
        name: ResetUserTrafficCalendarMonthRollingTask.CRON_NAME,
        timeZone: JOBS_TIME_ZONE,
        waitForCompletion: true,
    })
    async handleCron() {
        try {
            await this.usersQueuesService.resetMonthlyRollingUserTraffic();
        } catch (error) {
            this.logger.error(`Error in ResetUserTrafficCalendarMonthRollingTask: ${error}`);
        }
    }
}
