import { Queue } from 'bullmq';

import { Logger } from '@nestjs/common';

import { sleep } from './sleep';

export async function throttleQueues(
    queues: Queue[],
    logger: Logger,
    maxAttempts = 10,
): Promise<() => Promise<void>> {
    const activateQueues = async () => {
        const results = await Promise.allSettled(
            queues.map((q) => {
                logger.log(`Resuming ${q.name} queue after throttling.`);
                return q.resume();
            }),
        );
        const failure = results.find((result) => result.status === 'rejected');
        if (failure) throw failure.reason;
    };

    try {
        // A late pause must finish before rollback can safely resume the queues.
        const results = await Promise.allSettled(queues.map((q) => q.pause()));
        const failure = results.find((result) => result.status === 'rejected');
        if (failure) throw failure.reason;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const activeCounts = await Promise.all(
                queues.map(async (q) => ({ name: q.name, active: await q.getActiveCount() })),
            );

            const busy = activeCounts.filter((q) => q.active > 0);

            if (busy.length === 0) break;

            for (const q of busy) {
                logger.log(
                    `${q.name} has ${q.active} active workers (attempt ${attempt + 1}/${maxAttempts})`,
                );
            }

            await sleep(1_400);
        }

        const remaining = await Promise.all(
            queues.map(async (q) => ({ name: q.name, active: await q.getActiveCount() })),
        );
        for (const q of remaining.filter((q) => q.active > 0)) {
            logger.warn(
                `${q.name} still has ${q.active} active workers after ${maxAttempts} attempts.`,
            );
        }
        if (remaining.some((q) => q.active > 0)) {
            throw new Error('Queues still have active workers after throttling');
        }

        return activateQueues;
    } catch (error) {
        try {
            await activateQueues();
        } catch (resumeError) {
            throw new AggregateError([error, resumeError], 'Failed to throttle and resume queues');
        }
        throw error;
    }
}
