import type { ExternalSquadRepository } from '../src/modules/external-squads/repositories/external-squad.repository';
import type { InternalSquadRepository } from '../src/modules/internal-squads/repositories/internal-squad.repository';
import type { NodesQueuesService } from '../src/queue/_nodes';
import type { Job } from 'bullmq';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';

import { ok } from '../src/common/types';
import { ExternalSquadBulkActionsCommand } from '../src/modules/external-squads/commands/external-squad-bulk-actions';
import { ExternalSquadBulkActionsHandler } from '../src/modules/external-squads/commands/external-squad-bulk-actions/external-squad-bulk-actions.handler';
import { InternalSquadBulkActionsCommand } from '../src/modules/internal-squads/commands/internal-squad-bulk-actions';
import { InternalSquadBulkActionsHandler } from '../src/modules/internal-squads/commands/internal-squad-bulk-actions/internal-squad-bulk-actions.handler';
import { SQUADS_JOB_NAMES } from '../src/queue/_squads/constants';
import { SquadsQueueProcessor } from '../src/queue/_squads/squads-queue.processor';

const cases = [
    { name: SQUADS_JOB_NAMES.ADD_USERS_TO_EXTERNAL_SQUAD, internal: false },
    { name: SQUADS_JOB_NAMES.REMOVE_USERS_FROM_EXTERNAL_SQUAD, internal: false },
    { name: SQUADS_JOB_NAMES.ADD_USERS_TO_INTERNAL_SQUAD, internal: true },
    { name: SQUADS_JOB_NAMES.REMOVE_USERS_FROM_INTERNAL_SQUAD, internal: true },
];

for (const operation of cases) {
    const failures = operation.internal
        ? [
              'database',
              'command',
              'profiles-result',
              'profiles-throw',
              'enqueue-first',
              'enqueue-second',
              'no-profiles',
              null,
          ]
        : ['database', 'command', null];
    for (const failure of failures) {
        test(`${operation.name} reports ${failure ?? 'success'} through its job result`, async (context) => {
            context.mock.method(Logger.prototype, 'error', () => undefined);
            context.mock.method(Logger.prototype, 'log', () => undefined);
            const mutate = mock.fn(async (_uuid: string) => {
                if (failure === 'database') throw new Error('Database unavailable');
                return { affectedCount: 7 };
            });
            const repository = {
                addUsersToExternalSquad: mutate,
                removeUsersFromExternalSquad: mutate,
                addUsersToInternalSquad: mutate,
                removeUsersFromInternalSquad: mutate,
            };
            const externalHandler = new ExternalSquadBulkActionsHandler(
                repository as unknown as ExternalSquadRepository,
            );
            const internalHandler = new InternalSquadBulkActionsHandler(
                repository as unknown as InternalSquadRepository,
            );
            const profiles = failure === 'no-profiles' ? [] : ['first-profile', 'second-profile'];
            const findProfiles = mock.fn(async () => {
                if (failure === 'profiles-throw') throw new Error('Profile lookup unavailable');
                if (failure === 'profiles-result') return { isOk: false };
                return ok(profiles);
            });
            let queuedProfiles = 0;
            const startAllNodesByProfile = mock.fn(async (_payload: unknown) => {
                queuedProfiles++;
                if (
                    (failure === 'enqueue-first' && queuedProfiles === 1) ||
                    (failure === 'enqueue-second' && queuedProfiles === 2)
                ) {
                    throw new Error('Queue unavailable');
                }
            });
            const processor = new SquadsQueueProcessor(
                {
                    execute: async (command: unknown) => {
                        if (failure === 'command') throw new Error('Command unavailable');
                        if (command instanceof ExternalSquadBulkActionsCommand) {
                            return externalHandler.execute(command);
                        }
                        assert.ok(command instanceof InternalSquadBulkActionsCommand);
                        return internalHandler.execute(command);
                    },
                } as unknown as CommandBus,
                { execute: findProfiles } as unknown as QueryBus,
                { startAllNodesByProfile } as unknown as NodesQueuesService,
            );
            const job = {
                name: operation.name,
                data: { externalSquadUuid: 'squad-uuid', internalSquadUuid: 'squad-uuid' },
            } as Job;

            if (failure && failure !== 'no-profiles') {
                await assert.rejects(() => processor.process(job));
                if (failure === 'database' || failure === 'command') {
                    assert.equal(findProfiles.mock.callCount(), 0);
                    assert.equal(startAllNodesByProfile.mock.callCount(), 0);
                }
                return;
            }
            assert.deepEqual(await processor.process(job), ok({ affectedRows: 7 }));
            assert.equal(mutate.mock.callCount(), 1);
            assert.deepEqual(mutate.mock.calls[0].arguments, ['squad-uuid']);
            assert.deepEqual(
                startAllNodesByProfile.mock.calls.map((call) => call.arguments[0]),
                operation.internal
                    ? profiles.map((profileUuid) => ({
                          profileUuid,
                          emitter: 'internal-squad-actions',
                      }))
                    : [],
            );
        });
    }
}
