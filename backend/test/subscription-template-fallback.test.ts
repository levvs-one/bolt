import type { RawCacheService } from '../src/common/raw-cache';
import type { SubscriptionTemplateRepository } from '../src/modules/subscription-template/repositories/subscription-template.repository';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { CACHE_KEYS, type TSubscriptionTemplateType } from '../libs/contract/constants';
import { SubscriptionTemplateEntity } from '../src/modules/subscription-template/entities/subscription-template.entity';
import { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';

function createService(type: TSubscriptionTemplateType) {
    const json = type === 'SINGBOX' || type === 'XRAY_JSON';
    const content = (tag: string) =>
        json
            ? { templateJson: { outbounds: [{ tag }] } }
            : { templateYaml: `proxies: [{name: ${tag}}]` };
    const templates = new Map(
        ['Default', 'Custom'].map((name) => [
            name,
            new SubscriptionTemplateEntity({
                uuid: name,
                name,
                templateType: type,
                viewPosition: 0,
                tags: [],
                ...content(name),
            }),
        ]),
    );
    const cache = new Map<string, unknown>();
    const lookup = mock.fn(
        async (name: string) =>
            [...templates.values()].find((template) => template.name === name) ??
            templates.get('Default'),
    );
    const service = new SubscriptionTemplateService(
        {
            findByUUID: async (uuid: string) => templates.get(uuid),
            getTemplateByNameAndTypeOrGetDefault: lookup,
            update: async (patch: Partial<SubscriptionTemplateEntity>) => {
                const template = new SubscriptionTemplateEntity({
                    ...templates.get(patch.uuid!)!,
                    ...Object.fromEntries(
                        Object.entries(patch).filter(([, value]) => value !== undefined),
                    ),
                });
                templates.set(template.uuid, template);
                return template;
            },
            create: async (template: SubscriptionTemplateEntity) => {
                templates.set(template.uuid, template);
                return template;
            },
            deleteByUUID: async (uuid: string) => {
                // A subscription can refill the old cache before the deletion commits.
                await service.getCachedTemplateByType(type, templates.get(uuid)!.name);
                return templates.delete(uuid);
            },
        } as unknown as SubscriptionTemplateRepository,
        {
            get: async (key: string) => cache.get(key),
            set: async (key: string, value: unknown) => {
                cache.set(key, value);
            },
            del: async (key: string) => {
                cache.delete(key);
            },
        } as unknown as RawCacheService,
    );
    return { service, cache, lookup, content };
}

for (const type of ['SINGBOX', 'XRAY_JSON', 'MIHOMO', 'CLASH', 'STASH'] as const) {
    test(`missing ${type} templates see updated Default content immediately`, async () => {
        const fixture = createService(type);
        const before = await fixture.service.getCachedTemplateByType(type, 'Missing');
        const next = fixture.content('Updated');
        const updated = await fixture.service.updateTemplate(
            'Default',
            undefined,
            'templateJson' in next ? next.templateJson : undefined,
            next.templateYaml !== undefined
                ? Buffer.from(next.templateYaml).toString('base64')
                : undefined,
        );
        assert.equal(updated.isOk, true);
        const after = await fixture.service.getCachedTemplateByType(type, 'Missing');
        assert.notDeepEqual(after, before);
        assert.deepEqual(after, await fixture.service.getCachedTemplateByType(type));
        assert.equal(fixture.cache.has(CACHE_KEYS.SUBSCRIPTION_TEMPLATE('Missing', type)), false);
    });

    test(`creating a missing ${type} template replaces its fallback`, async () => {
        const fixture = createService(type);
        const before = await fixture.service.getCachedTemplateByType(type, 'Missing');
        assert.equal((await fixture.service.createTemplate('Missing', type)).isOk, true);
        assert.notDeepEqual(await fixture.service.getCachedTemplateByType(type, 'Missing'), before);
    });

    test(`renaming a ${type} template replaces the destination fallback`, async () => {
        const fixture = createService(type);
        const custom = await fixture.service.getCachedTemplateByType(type, 'Custom');
        await fixture.service.getCachedTemplateByType(type, 'Missing');
        assert.equal(
            (await fixture.service.updateTemplate('Custom', 'Missing', undefined, undefined)).isOk,
            true,
        );
        assert.deepEqual(await fixture.service.getCachedTemplateByType(type, 'Missing'), custom);
    });

    test(`existing ${type} templates retain their content cache`, async () => {
        const fixture = createService(type);
        const first = await fixture.service.getCachedTemplateByType(type, 'Custom');
        assert.deepEqual(await fixture.service.getCachedTemplateByType(type, 'Custom'), first);
        assert.equal(fixture.lookup.mock.callCount(), 1);
    });

    test(`deleting a ${type} template clears content cached during the database write`, async () => {
        const fixture = createService(type);
        await fixture.service.getCachedTemplateByType(type, 'Custom');
        if (type === 'XRAY_JSON') {
            fixture.cache.set(CACHE_KEYS.XRAY_JSON_TEMPLATE('Custom'), { outbounds: [] });
        }
        assert.equal((await fixture.service.deleteTemplate('Custom')).isOk, true);
        assert.deepEqual(
            await fixture.service.getCachedTemplateByType(type, 'Custom'),
            await fixture.service.getCachedTemplateByType(type),
        );
        if (type === 'XRAY_JSON') {
            assert.equal(fixture.cache.has(CACHE_KEYS.XRAY_JSON_TEMPLATE('Custom')), false);
        }
    });
}
