import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * How the app connects to the database.
 *
 * The sessions are pinned to UTC: `@prisma/adapter-pg` reads a `timestamptz`
 * as the text PostgreSQL renders it in, with its offset replaced by `+00:00`,
 * so a session in another time zone would shift every timestamp by that
 * zone's offset. The official `postgres` image defaults to UTC, but the app
 * must not depend on the server's default.
 */
export function prismaClientOptions(
  log?: Prisma.PrismaClientOptions['log'],
): Prisma.PrismaClientOptions {
  return {
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL,
      options: '-c timezone=UTC',
    }),
    ...(log ? { log } : {}),
  };
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super(prismaClientOptions());
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
