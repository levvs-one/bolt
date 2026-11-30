import type { RawCacheService } from '../src/common/raw-cache';
import type { ExternalSquadRepository } from '../src/modules/external-squads/repositories/external-squad.repository';
import type { SquadsQueueService } from '../src/queue/_squads';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ExternalSquadService } from '../src/modules/external-squads/external-squads.service';
import { GetCachedTemplateNameHandler } from '../src/modules/external-squads/queries/get-template-name/get-cached-template-name.handler';
import { GetCachedTemplateNameQuery } from '../src/modules/external-squads/queries/get-template-name/get-cached-template-name.query';

for (const [action, initial, next] of [
    ['assign', null, 'new-template'],
    ['replace', 'old-template', 'new-template'],
    ['remove', 'old-template', null],
] as const) {
    test(`external squad template ${action} invalidates cached results after persistence`, async (context) => {
        const uuid = '921f85e4-89ea-4623-94a1-bd510fb8ba26';
        let selected: string | null = initial;
        const cache = new Map<string, string>();
        const rawCache = {
            getString: async (key: string) => cache.get(key) ?? null,
            setString: async (key: string, value: string) => {
                cache.set(key, value);
            },
            del: async (key: string) => {
                cache.delete(key);
            },
        } as unknown as RawCacheService;
        const repository = {
            getExternalSquadByUuid: async () => ({
                uuid,
                templates: selected ? [{ templateType: 'MIHOMO', templateUuid: selected }] : [],
            }),
            getTemplateName: async () => selected,
            update: async () => ({ uuid }),
        } as unknown as ExternalSquadRepository;
        const handler = new GetCachedTemplateNameHandler(repository, rawCache);
        const query = new GetCachedTemplateNameQuery(uuid, 'MIHOMO');
        const service = new ExternalSquadService(repository, {} as SquadsQueueService, rawCache);

        context.mock.method(
            service as unknown as { syncExternalSquadTemplates: () => Promise<void> },
            'syncExternalSquadTemplates',
            async () => {
                // A subscription can read the old assignment while the write is in progress.
                await handler.execute(query);
                selected = next;
            },
        );
        assert.equal((await handler.execute(query)).isOk, initial !== null);
        const updated = await service.updateExternalSquad({
            uuid,
            templates: next ? [{ templateType: 'MIHOMO', templateUuid: next }] : [],
        });
        assert.equal(updated.isOk, true);
        const result = await handler.execute(query);
        assert.equal(result.isOk, next !== null);
        if (result.isOk) assert.equal(result.response, next);
    });
}
