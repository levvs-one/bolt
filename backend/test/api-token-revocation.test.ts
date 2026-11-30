import type { TypedConfigService } from '../src/common/config/app-config';
import type { ScopeCatalogService } from '../src/modules/api-tokens/scope-catalog.service';
import type { IJWTAuthPayload } from '../src/modules/auth/interfaces';

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
    Controller,
    type ExecutionContext,
    Get,
    HttpException,
    Module,
    Req,
    UseGuards,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';

import { ROLE, SCOPE_WILDCARD } from '../libs/contract/constants';
import { JwtDefaultGuard } from '../src/common/guards/jwt-guards/def-jwt-guard';
import { RawCacheService } from '../src/common/raw-cache';
import { ApiTokensService } from '../src/modules/api-tokens/api-tokens.service';
import { ApiTokenEntity } from '../src/modules/api-tokens/entities/api-token.entity';
import { GetTokenByUuidHandler } from '../src/modules/api-tokens/queries/get-token-by-uuid/get-token-by-uuid.handler';
import { ApiTokensRepository } from '../src/modules/api-tokens/repositories/api-tokens.repository';
import { JwtStrategy } from '../src/modules/auth/strategies/jwt.strategy';

const TEST_TIMEOUT_MS = 5_000;
const TEST_SECRET_BYTES = 32;
const TOKEN_TTL_SECONDS = 60;
const EXPIRED_TOKEN_TTL_SECONDS = -1;
const jwtSecret = randomBytes(TEST_SECRET_BYTES).toString('hex');
const jwt = new JwtService({ secret: jwtSecret });
new JwtStrategy({ getOrThrow: () => jwtSecret } as unknown as TypedConfigService);

@Module({})
class GuardTestModule {}

@Controller('protected')
@UseGuards(JwtDefaultGuard)
class GuardTestController {
    @Get()
    getScopes(@Req() request: { user: IJWTAuthPayload }) {
        return { scopes: request.user.scopes };
    }
}

async function createFixture(blockFirstLookup = false) {
    const uuid = randomUUID();
    const state = {
        token: new ApiTokenEntity({
            uuid,
            name: 'Test token',
            scopes: [SCOPE_WILDCARD],
        }) as ApiTokenEntity | null,
    };
    const cache = new Map<string, string[]>();
    const lookupStarted = Promise.withResolvers<void>();
    const lookupMayFinish = Promise.withResolvers<void>();
    let lookups = 0;
    const repository = {
        findFirstByCriteria: async () => {
            const snapshot = state.token;
            if (blockFirstLookup && lookups++ === 0) {
                lookupStarted.resolve();
                await lookupMayFinish.promise;
            }
            return snapshot;
        },
        findByUUID: async () => state.token,
        deleteByUUID: async () => {
            state.token = null;
            return true;
        },
    } as unknown as ApiTokensRepository;
    const rawCache = {
        get: async (key: string) => cache.get(key) ?? null,
        set: async (key: string, scopes: string[]) => {
            cache.set(key, scopes);
        },
        del: async (key: string) => {
            cache.delete(key);
        },
    } as unknown as RawCacheService;
    const queryHandler = new GetTokenByUuidHandler(repository);
    const app = await NestFactory.create(
        {
            module: GuardTestModule,
            controllers: [GuardTestController],
            providers: [
                JwtDefaultGuard,
                { provide: RawCacheService, useValue: rawCache },
                {
                    provide: QueryBus,
                    useValue: { execute: queryHandler.execute.bind(queryHandler) },
                },
            ],
        },
        { logger: false },
    );
    const service = new ApiTokensService(
        rawCache,
        repository,
        {} as CommandBus,
        {} as TypedConfigService,
        {} as ScopeCatalogService,
        new EventEmitter2(),
    );
    const request = (expiresIn = TOKEN_TTL_SECONDS) => {
        const token = jwt.sign({ uuid, role: ROLE.API }, { expiresIn });
        const request: { headers: Record<string, string>; user?: IJWTAuthPayload } = {
            headers: { authorization: `Bearer ${token}` },
        };
        const context = {
            switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) }),
        } as unknown as ExecutionContext;
        return { request, context };
    };

    return {
        app,
        guard: app.get(JwtDefaultGuard),
        service,
        uuid,
        state,
        cache,
        request,
        lookupStarted,
        lookupMayFinish,
    };
}

test(
    'an authorization racing token deletion cannot keep the deleted token authorized',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
        const fixture = await createFixture(true);
        try {
            const inFlight = fixture.guard.canActivate(fixture.request().context);
            await fixture.lookupStarted.promise;

            const deleted = await fixture.service.delete(fixture.uuid);
            fixture.lookupMayFinish.resolve();
            await inFlight;

            assert.equal(deleted.isOk, true);
            assert.equal(await fixture.guard.canActivate(fixture.request().context), false);
        } finally {
            fixture.lookupMayFinish.resolve();
            await fixture.app.close();
        }
    },
);

test('stale cached scopes never authorize a token missing from the database', async () => {
    const fixture = await createFixture();
    try {
        fixture.state.token = null;
        fixture.cache.set(`api:${fixture.uuid}`, [SCOPE_WILDCARD]);

        assert.equal(await fixture.guard.canActivate(fixture.request().context), false);
    } finally {
        await fixture.app.close();
    }
});

test('an existing API token keeps its database scopes without the browser-only header', async () => {
    const fixture = await createFixture();
    try {
        const { context, request } = fixture.request();

        assert.equal(await fixture.guard.canActivate(context), true);
        assert.deepEqual(request.user?.scopes, [SCOPE_WILDCARD]);
    } finally {
        await fixture.app.close();
    }
});

test('an expired JWT is rejected even when wildcard scopes remain cached', async () => {
    const fixture = await createFixture();
    try {
        fixture.cache.set(`api:${fixture.uuid}`, [SCOPE_WILDCARD]);

        await assert.rejects(
            fixture.guard.canActivate(fixture.request(EXPIRED_TOKEN_TTL_SECONDS).context),
            (error: unknown) => error instanceof HttpException && error.getStatus() === 401,
        );
    } finally {
        await fixture.app.close();
    }
});

test(
    'a protected HTTP endpoint returns 403 after the revocation race',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
        const fixture = await createFixture(true);
        try {
            await fixture.app.listen(0, '127.0.0.1');
            const url = `${await fixture.app.getUrl()}/protected`;
            const { headers } = fixture.request().request;
            const inFlight = fetch(url, { headers });
            await fixture.lookupStarted.promise;

            const deleted = await fixture.service.delete(fixture.uuid);
            fixture.lookupMayFinish.resolve();
            const startedBeforeDeletion = await inFlight;
            assert.equal(deleted.isOk, true);
            assert.equal(startedBeforeDeletion.status, 200);
            assert.deepEqual(await startedBeforeDeletion.json(), { scopes: [SCOPE_WILDCARD] });

            const afterDeletion = await fetch(url, { headers });
            assert.equal(afterDeletion.status, 403);
        } finally {
            fixture.lookupMayFinish.resolve();
            await fixture.app.close();
        }
    },
);
