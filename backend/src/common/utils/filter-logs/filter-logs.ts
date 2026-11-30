import type { Request } from 'express';
import type { FormatFn } from 'morgan';

import winston from 'winston';

const contextsToIgnore = ['InstanceLoader', 'RoutesResolver', 'RouterExplorer'];

export const getLogRoute = (request: Request): string => {
    // Полный URL и заголовки могут содержать ключ доступа к подписке.
    return typeof request.route?.path === 'string' ? request.route.path : '[unmatched]';
};

export const httpLogFormat: FormatFn<Request> = (tokens, request, response) => {
    const route = getLogRoute(request);
    return [
        tokens['remote-addr'](request, response) ?? '-',
        '-',
        `"${tokens.method(request, response)} ${route} HTTP/${tokens['http-version'](request, response)}"`,
        tokens.status(request, response) ?? '-',
        tokens.res(request, response, 'content-length') ?? '-',
    ].join(' ');
};

export const customLogFilter = winston.format((info) => {
    if (info.context) {
        const contextValue = String(info.context);
        if (contextValue.endsWith('Queue')) {
            return false;
        }

        if (contextsToIgnore.some((ctx) => contextValue === ctx)) {
            return false;
        }
    }
    return info;
});
