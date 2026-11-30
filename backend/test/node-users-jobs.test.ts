import type { AxiosService } from '../src/common/axios';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { NODES_JOB_NAMES } from '../src/queue/_nodes/constants/nodes-job-name.constant';
import { NodeBulkUsersQueueProcessor } from '../src/queue/_nodes/processors/node-bulk-users.processor';
import { NodeUsersQueueProcessor } from '../src/queue/_nodes/processors/node-users.processor';

const scenarios = [
    { name: NODES_JOB_NAMES.ADD_USER_TO_NODE, method: 'addUser', bulk: false },
    { name: NODES_JOB_NAMES.REMOVE_USER_FROM_NODE, method: 'deleteUser', bulk: false },
    { name: NODES_JOB_NAMES.ADD_USERS_TO_NODE, method: 'addUsers', bulk: true },
    { name: NODES_JOB_NAMES.REMOVE_USERS_FROM_NODE, method: 'deleteUsers', bulk: true },
    { name: NODES_JOB_NAMES.DROP_USERS_CONNECTIONS, method: 'dropUsersConnections', bulk: true },
    { name: NODES_JOB_NAMES.DROP_IPS_CONNECTIONS, method: 'dropIpsConnections', bulk: true },
    { name: NODES_JOB_NAMES.BLOCK_IPS, method: 'blockIps', bulk: true },
    { name: NODES_JOB_NAMES.UNBLOCK_IPS, method: 'unblockIps', bulk: true },
    { name: NODES_JOB_NAMES.RECREATE_TABLES, method: 'recreateTables', bulk: true },
];

for (const scenario of scenarios) {
    for (const reject of [false, true]) {
        test(`fails ${scenario.name} when the node ${reject ? 'throws' : 'rejects the operation'}`, async () => {
            const failure = new Error('Node unavailable');
            const request = mock.fn(async () => {
                if (reject) throw failure;
                return { isOk: false, message: failure.message };
            });
            const axios = { [scenario.method]: request } as unknown as AxiosService;
            const processor = scenario.bulk
                ? new NodeBulkUsersQueueProcessor(axios)
                : new NodeUsersQueueProcessor(axios);
            const job = {
                name: scenario.name,
                data: {
                    data: {},
                    node: { address: 'node.example', port: 3000, proxyUrl: null },
                },
            } as Job;

            await assert.rejects(processor.process(job), /Node unavailable/);
            assert.equal(request.mock.callCount(), 1);
        });
    }

    test(`returns the successful result of ${scenario.name}`, async () => {
        const result = { isOk: true, response: {} };
        const request = mock.fn(async () => result);
        const axios = { [scenario.method]: request } as unknown as AxiosService;
        const processor = scenario.bulk
            ? new NodeBulkUsersQueueProcessor(axios)
            : new NodeUsersQueueProcessor(axios);
        const job = {
            name: scenario.name,
            data: {
                data: {},
                node: { address: 'node.example', port: 3000, proxyUrl: null },
            },
        } as Job;

        assert.equal(await processor.process(job), result);
        const expectedArgs =
            scenario.name === NODES_JOB_NAMES.RECREATE_TABLES
                ? [job.data.node]
                : [job.data.data, job.data.node];
        assert.deepEqual(request.mock.calls[0].arguments, expectedArgs);
    });
}
