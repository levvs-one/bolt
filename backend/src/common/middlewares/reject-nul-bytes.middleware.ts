import { NextFunction, Request, Response } from 'express';

import { HttpStatus } from '@nestjs/common';

const NUL = '\u0000';
// В строке запроса нулевой байт приходит как %00, а в JSON-параметрах (filters, sorting)
// ещё и экранированным \u0000, который потом раскрывает JSON.parse.
const ENCODED_NUL = /%00|(%5C|\\)u0000/i;

function hasNul(value: unknown): boolean {
    const pending = [value];
    while (pending.length > 0) {
        const current = pending.pop();
        if (typeof current === 'string' && current.includes(NUL)) return true;
        if (Array.isArray(current)) {
            for (const nested of current) pending.push(nested);
            continue;
        }
        if (current !== null && typeof current === 'object') {
            for (const [key, nested] of Object.entries(current)) {
                if (key.includes(NUL)) return true;
                pending.push(nested);
            }
        }
    }
    return false;
}

/**
 * Postgres не хранит нулевой байт ни в text, ни в jsonb: запрос с ним падал в базе и
 * отвечал 500. Отказ здесь — тем же ответом, что и у валидации.
 */
export function rejectNulBytesMiddleware(req: Request, res: Response, next: NextFunction) {
    if (ENCODED_NUL.test(req.originalUrl) || hasNul(req.body)) {
        res.status(HttpStatus.BAD_REQUEST).json({
            statusCode: HttpStatus.BAD_REQUEST,
            message: 'Validation failed',
        });
        return;
    }

    return next();
}
