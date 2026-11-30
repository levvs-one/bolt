import 'reflect-metadata';
import type { NextFunction, Request, Response } from 'express';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { ROLE } from '../libs/contract/constants';
import { Roles } from '../src/common/decorators/roles';
import { RolesGuard } from '../src/common/guards/roles/roles.guard';

@UseGuards(RolesGuard)
@Controller()
class TestController {
    @Roles(ROLE.ADMIN)
    @Get('admin')
    admin() {
        return 'admin';
    }

    @Get('unrestricted')
    unrestricted() {
        return 'unrestricted';
    }
}

@Module({ controllers: [TestController], providers: [RolesGuard] })
class TestModule {}

test('role guard requires an exact role and rejects absent or malformed users with 403', async () => {
    const app = await NestFactory.create(TestModule, { logger: false });
    app.use((request: Request, _response: Response, next: NextFunction) => {
        const role = request.header('test-role');
        if (role !== undefined) Object.assign(request, { user: { role: JSON.parse(role) } });
        next();
    });
    await app.listen(0, '127.0.0.1');
    try {
        const url = await app.getUrl();
        for (const [role, status] of [
            ['SUPERADMIN', 403],
            ['ADMIN_READONLY', 403],
            [undefined, 403],
            [null, 403],
            [{}, 403],
            [[ROLE.ADMIN], 403],
            [ROLE.API, 403],
            [ROLE.ADMIN, 200],
        ] as const) {
            const response = await fetch(`${url}/admin`, {
                headers: role === undefined ? {} : { 'test-role': JSON.stringify(role) },
            });
            await response.arrayBuffer();
            assert.equal(response.status, status, JSON.stringify(role));
        }
        const response = await fetch(`${url}/unrestricted`);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'unrestricted');
    } finally {
        await app.close();
    }
});
