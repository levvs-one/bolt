import { Job } from 'bullmq';

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';

import { AxiosService } from '@common/axios';
import { ERRORS } from '@libs/contracts/constants';

import { DeleteNodeByUuidCommand } from '@modules/nodes/commands/delete-node-by-uuid';
import { UpdateNodeCommand } from '@modules/nodes/commands/update-node';
import { GetNodeByUuidQuery } from '@modules/nodes/queries/get-node-by-uuid';

import { QUEUES_NAMES } from '@queue/queue.enum';

import { NODES_JOB_NAMES } from '../constants/nodes-job-name.constant';

@Processor(QUEUES_NAMES.NODES.STOP, {
    concurrency: 30,
})
export class StopNodeProcessor extends WorkerHost {
    private readonly logger = new Logger(StopNodeProcessor.name);

    constructor(
        private readonly axios: AxiosService,
        private readonly queryBus: QueryBus,
        private readonly commandBus: CommandBus,
    ) {
        super();
    }

    async process(job: Job<{ nodeUuid: string; isNeedToBeDeleted: boolean }>): Promise<boolean> {
        try {
            const { nodeUuid, isNeedToBeDeleted } = job.data;

            const result = await this.queryBus.execute(new GetNodeByUuidQuery(nodeUuid));

            if (!result.isOk) {
                if (result.code === ERRORS.NODE_NOT_FOUND.code) return false;
                throw new Error(`Failed to read Node ${nodeUuid} before stopping`);
            }

            if (isNeedToBeDeleted) {
                await this.commandBus.execute(new DeleteNodeByUuidCommand(nodeUuid));
                return true;
            }

            const stopped = await this.axios.stopXray({
                address: result.response.address,
                port: result.response.port,
                proxyUrl: result.response.proxyUrl,
            });

            if (!stopped.isOk) {
                throw new Error(`Failed to stop Node ${nodeUuid}`);
            }

            if (!isNeedToBeDeleted) {
                const updated = await this.commandBus.execute(
                    new UpdateNodeCommand({
                        uuid: result.response.uuid,
                        lastStatusMessage: null,
                        lastStatusChange: new Date(),
                        isConnected: false,
                        isConnecting: false,
                        isDisabled: true,
                    }),
                );
                if (!updated.isOk) {
                    throw new Error(`Failed to save stopped Node ${nodeUuid}`);
                }
            }

            return true;
        } catch (error) {
            this.logger.error(`Error handling "${NODES_JOB_NAMES.STOP_NODE}" job: ${error}`);
            throw error;
        }
    }
}
