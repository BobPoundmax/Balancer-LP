/**
 * Re-export PrismaClient so other workspace packages (e.g. price-engine) can use
 * the same generated client without duplicating the schema.
 */
export { PrismaClient } from '@prisma/client';
