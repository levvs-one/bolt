import { ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { GetHwidDevicesQueryDto } from '../src/modules/hwid-user-devices/dtos/get-all-hwid-devices.dto';
import { GetTopUsersByHwidDevicesQueryDto } from '../src/modules/hwid-user-devices/dtos/get-top-users-by-hwid-devices.dto';
import { GetInfraBillingRecordsQueryDto } from '../src/modules/infra-billing/dtos/get-infra-billing-records.dto';
import { GetInternalSquadUsageQueryDto } from '../src/modules/internal-squads/dtos/get-internal-squad-usage.dto';
import { GetTorrentBlockerReportsQueryDto } from '../src/modules/node-plugins/dtos/node-plugins.dtos';
import { GetStatsNodesUsageQueryDto } from '../src/modules/nodes-usage-history/dtos/get-stats-nodes-usage.dto';
import { GetStatsNodeUsersUsageQueryDto } from '../src/modules/nodes-user-usage-history/dtos/get-stats-node-users-usage.dto';
import { GetStatsNodesUsersUsageQueryDto } from '../src/modules/nodes-user-usage-history/dtos/get-stats-nodes-users-usage.dto';
import { GetStatsUserUsageQueryDto } from '../src/modules/nodes-user-usage-history/dtos/get-stats-user-usage.dto';
import { GetSubscriptionsQueryDto } from '../src/modules/subscription/dto/get-subscriptions.dto';
import { GetSubscriptionRequestHistoryQueryDto } from '../src/modules/user-subscription-request-history/dtos/get-subscription-request-history.dto';
import { GetUsersStreamQueryDto } from '../src/modules/users/dtos/get-users-stream.dto';
import { GetUsersQueryDto } from '../src/modules/users/dtos/get-users.dto';

const pipe = new ZodValidationPipe();
const endpoints = {
    users: GetUsersQueryDto,
    devices: GetHwidDevicesQueryDto,
    history: GetSubscriptionRequestHistoryQueryDto,
    reports: GetTorrentBlockerReportsQueryDto,
};

for (const [name, dto] of Object.entries(endpoints)) {
    test(`${name} rejects fractional page sizes before querying the database`, () => {
        for (const size of [1.5, '1.5', 999.5, '999.5']) {
            assert.throws(
                () => pipe.transform({ size }, { type: 'query', metatype: dto }),
                (error) => error instanceof BadRequestException && error.getStatus() === 400,
            );
        }
        for (const size of [1, '1', 25, '25', 1000, '1000']) {
            assert.equal(
                pipe.transform({ size }, { type: 'query', metatype: dto }).size,
                Number(size),
            );
        }
    });

    test(`${name} keeps decoded queries, encoded queries and defaults compatible`, () => {
        const query = {
            filters: [
                { id: 'username', value: 'Устройство <&>' },
                { id: 'expireAt', value: ['2026-01-01', '2026-01-02'] },
            ],
            filterModes: { username: 'contains', expireAt: 'between' },
            sorting: [{ id: 'createdAt', desc: false }],
        };
        for (const encoded of [false, true]) {
            const input = encoded
                ? Object.fromEntries(
                      Object.entries(query).map(([field, value]) => [field, JSON.stringify(value)]),
                  )
                : query;
            assert.deepEqual(pipe.transform(input, { type: 'query', metatype: dto }), {
                start: 0,
                size: 25,
                ...query,
            });
        }
        assert.deepEqual(pipe.transform({}, { type: 'query', metatype: dto }), {
            start: 0,
            size: 25,
        });
    });
}

const numericQueries = [
    { name: 'HWID ranking', dto: GetTopUsersByHwidDevicesQueryDto, fields: ['size'], required: {} },
    { name: 'subscriptions', dto: GetSubscriptionsQueryDto, fields: ['size'], required: {} },
    {
        name: 'billing records',
        dto: GetInfraBillingRecordsQueryDto,
        fields: ['size'],
        required: {},
    },
    {
        name: 'user stream',
        dto: GetUsersStreamQueryDto,
        fields: ['size', 'cursor', 'telegramId'],
        required: {},
    },
    {
        name: 'internal squad usage',
        dto: GetInternalSquadUsageQueryDto,
        fields: ['limit', 'cursor', 'minTotalBytes'],
        required: { start: '2026-01-01', end: '2026-01-02' },
    },
    ...[
        {
            name: 'node traffic statistics',
            dto: GetStatsNodesUsageQueryDto,
            fields: ['topNodesLimit'],
        },
        {
            name: 'user traffic statistics',
            dto: GetStatsUserUsageQueryDto,
            fields: ['topNodesLimit'],
        },
        {
            name: 'node users traffic statistics',
            dto: GetStatsNodeUsersUsageQueryDto,
            fields: ['topUsersLimit'],
        },
        {
            name: 'nodes users traffic statistics',
            dto: GetStatsNodesUsersUsageQueryDto,
            fields: ['topUsersLimit'],
        },
    ].map((endpoint) => ({ ...endpoint, required: { start: '2026-01-01', end: '2026-01-02' } })),
];

for (const { name, dto, fields, required } of numericQueries) {
    for (const field of fields) {
        test(`${name} rejects fractional and unsafe ${field} values before numeric database operations`, () => {
            for (const value of ['1.5', '9007199254740993']) {
                assert.throws(
                    () =>
                        pipe.transform(
                            { ...required, [field]: value },
                            { type: 'query', metatype: dto },
                        ),
                    (error) => error instanceof BadRequestException && error.getStatus() === 400,
                );
            }
            const result = pipe.transform(
                { ...required, [field]: '1' },
                { type: 'query', metatype: dto },
            );
            assert.equal(result[field as keyof typeof result], 1);
        });
    }
}
