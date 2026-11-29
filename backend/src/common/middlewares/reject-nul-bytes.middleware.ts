import { NextFunction, Request, Response } from 'express';

import { HttpStatus } from '@nestjs/common';

const NUL = '\u0000';
// В строке запроса нулевой байт приходит как %00, а в JSON-параметрах (filters, sorting)
// ещё и экранированным \u0000, который потом раскрывает JSON.parse.
const ENCODED_NUL = /%00|(%5C|\\)u0000/i;

function hasNul(value: unknown): boolean {
    if (typeof value === 'string') return value.includes(NUL);
    if (Array.isArray(value)) return value.some(hasNul);
    if (value !== null && typeof value === 'object') {
        return Object.entries(value).some(([key, nested]) => key.includes(NUL) || hasNul(nested));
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
