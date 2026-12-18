import { beforeEach, describe, expect, it } from '@jest/globals';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { User } from '../../../src/generated/prisma/client.js';
import { PrismaService } from '../../../src/prisma/prisma.service.js';
import { UserService } from '../../../src/users/user.service.js';

const alice: User = { id: 1, name: 'Alice' };

describe('UserService', () => {
  let prisma: DeepMockProxy<PrismaService>;
  let users: UserService;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    users = new UserService(prisma);
  });

  it('finds a user by name', async () => {
    prisma.user.findFirst.mockResolvedValue(alice);

    await expect(users.getUser('Alice')).resolves.toBe(alice);
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { name: 'Alice' },
    });
  });

  it('answers null for an unknown user', async () => {
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(users.getUser('Nobody')).resolves.toBeNull();
  });

  it('lists the users in a stable order', async () => {
    prisma.user.findMany.mockResolvedValue([alice]);

    await expect(users.getUsers()).resolves.toEqual([alice]);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      orderBy: { id: 'asc' },
    });
  });
});
