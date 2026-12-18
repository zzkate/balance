import { Injectable } from '@nestjs/common';
import type { User as UserRow } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Reads users. Their accounts and transactions are loaded by the field resolvers. */
@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  getUser(name: string): Promise<UserRow | null> {
    return this.prisma.user.findFirst({ where: { name } });
  }

  getUsers(): Promise<UserRow[]> {
    return this.prisma.user.findMany({ orderBy: { id: 'asc' } });
  }
}
