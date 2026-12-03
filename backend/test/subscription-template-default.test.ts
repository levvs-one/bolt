import type { RawCacheService } from '../src/common/raw-cache';
import type { SubscriptionTemplateRepository } from '../src/modules/subscription-template/repositories/subscription-template.repository';

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { Logger } from '@nestjs/common';

import { ERRORS, type TSubscriptionTemplateType } from '../libs/contract/constants';
import { DEFAULT_TEMPLATE_SINGBOX } from '../src/modules/subscription-template/constants';
import { SubscriptionTemplateEntity } from '../src/modules/subscription-template/entities/subscription-template.entity';
import { SingBoxGeneratorService } from '../src/modules/subscription-template/generators/singbox.generator.service';
import { SubscriptionTemplateService } from '../src/modules/subscription-template/subscription-template.service';

function createService(type: TSubscriptionTemplateType, name = 'Default') {
    let template = new SubscriptionTemplateEntity({
        uuid: 'template-uuid',
        name,
        templateType: type,
        viewPosition: 0,
        tags: [],
        templateJson: structuredClone(DEFAULT_TEMPLATE_SINGBOX),
        templateYaml: 'proxies: []',
    });
    const update = mock.fn(async (patch: Partial<SubscriptionTemplateEntity>) => {
        template = new SubscriptionTemplateEntity({
            ...template,
            ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
        });
        return template;
    });
    const cache = new Map<string, unknown>();
    const invalidate = mock.fn(async (key: string) => {
        cache.delete(key);
    });
    const service = new SubscriptionTemplateService(
        {
            findByUUID: async () => new SubscriptionTemplateEntity(template),
            getTemplateByNameAndTypeOrGetDefault: async (requestedName: string) =>
                template.name === requestedName || template.name === 'Default' ? template : null,
            update,
        } as unknown as SubscriptionTemplateRepository,
        {
            get: async (key: string) => cache.get(key),
            set: async (key: string, value: unknown) => {
                cache.set(key, value);
            },
            del: invalidate,
        } as unknown as RawCacheService,
    );
    return { service, update, invalidate };
}

for (const type of ['SINGBOX', 'XRAY_JSON', 'MIHOMO', 'CLASH', 'STASH'] as const) {
    test(`the default ${type} template cannot be renamed or made deletable`, async () => {
        const fixture = createService(type);
        const result = await fixture.service.updateTemplate(
            'template-uuid',
            'Renamed',
            undefined,
            undefined,
        );
        assert.deepEqual(result, { isOk: false, ...ERRORS.RESERVED_TEMPLATE_NAME });
        assert.equal(fixture.update.mock.callCount(), 0);
        assert.equal(fixture.invalidate.mock.callCount(), 0);
        const deletion = await fixture.service.deleteTemplate('template-uuid');
        assert.deepEqual(deletion, { isOk: false, ...ERRORS.RESERVED_TEMPLATE_CANNOT_BE_DELETED });
    });

    test(`the default ${type} template still permits content updates`, async () => {
        const fixture = createService(type);
        const json = type === 'SINGBOX' || type === 'XRAY_JSON';
        const result = await fixture.service.updateTemplate(
            'template-uuid',
            undefined,
            json ? { outbounds: [] } : undefined,
            json ? undefined : Buffer.from('proxies: []').toString('base64'),
        );
        assert.equal(result.isOk, true);
        assert.equal(fixture.update.mock.callCount(), 1);
    });
}

test('a refused Default rename preserves the ordinary sing-box subscription output', async (context) => {
    context.mock.method(Logger.prototype, 'error', () => undefined);
    const fixture = createService('SINGBOX');
    await fixture.service.updateTemplate('template-uuid', 'Renamed', undefined, undefined);
    const serialized = await new SingBoxGeneratorService(fixture.service).generateConfig([]);
    assert.ok(JSON.parse(serialized).outbounds.length > 0);
});

test('custom template names remain editable while assigning Default stays forbidden', async () => {
    const fixture = createService('SINGBOX', 'Custom');
    assert.equal(
        (await fixture.service.updateTemplate('template-uuid', 'Renamed', undefined, undefined))
            .isOk,
        true,
    );
    assert.deepEqual(
        await fixture.service.updateTemplate('template-uuid', 'Default', undefined, undefined),
        { isOk: false, ...ERRORS.RESERVED_TEMPLATE_NAME },
    );
    assert.equal(fixture.update.mock.callCount(), 1);
});
