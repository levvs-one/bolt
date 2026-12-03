import { ZodValidationPipe } from 'nestjs-zod';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { GetHwidDevicesQueryDto } from '../src/modules/hwid-user-devices/dtos/get-all-hwid-devices.dto';
import { GetTorrentBlockerReportsQueryDto } from '../src/modules/node-plugins/dtos/node-plugins.dtos';
import { GetSubscriptionRequestHistoryQueryDto } from '../src/modules/user-subscription-request-history/dtos/get-subscription-request-history.dto';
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
