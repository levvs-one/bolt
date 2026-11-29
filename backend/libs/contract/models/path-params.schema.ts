import { z } from 'zod';

// int, а не просто number: дробный или больше безопасного целого ID падал в BigInt/Postgres с 500.
export const numberParamSchema = z.coerce.number().int().positive();
