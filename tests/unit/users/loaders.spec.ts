import { beforeEach, describe, expect, it } from '@jest/globals';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { Prisma } from '../../../src/generated/prisma/client.js';
import type {
  Account,
  Transaction,
} from '../../../src/generated/prisma/client.js';
import { PrismaService } from '../../../src/prisma/prisma.service.js';
import { createLoaders } from '../../../src/users/loaders.js';

const dec = (text: string) => new Prisma.Decimal(text);

function account(id: number, userId: number): Account {
  return { id, userId, currency: 'USD', balance: dec('0') };
}

function transaction(
  id: number,
  from: number | null,
  to: number | null,
): Transaction & { children: Transaction[] } {
  return {
    id,
    idempotencyKey: null,
    accountFromId: from,
    accountToId: to,
    amount: dec('1'),
    status: 'COMPLETED',
    parentId: null,
    createdAt: new Date('2026-06-15T12:00:00Z'),
    children: [],
  };
}

describe('loaders', () => {
  let prisma: DeepMockProxy<PrismaService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
  });

  describe('accountsByUser', () => {
    it('loads the accounts of every user of the batch with one query', async () => {
      prisma.account.findMany.mockResolvedValue([
        account(101, 1),
        account(102, 1),
        account(201, 2),
      ]);
      const { accountsByUser } = createLoaders(prisma);

      const [alice, bob, carole] = await Promise.all([
        accountsByUser.load(1),
        accountsByUser.load(2),
        accountsByUser.load(3),
      ]);

      expect(prisma.account.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.account.findMany).toHaveBeenCalledWith({
        where: { userId: { in: [1, 2, 3] } },
        orderBy: { id: 'asc' },
      });
      expect(alice.map(({ id }) => id)).toEqual([101, 102]);
      expect(bob.map(({ id }) => id)).toEqual([201]);
      expect(carole).toEqual([]);
    });

    it('answers a repeated key from its cache', async () => {
      prisma.account.findMany.mockResolvedValue([account(101, 1)]);
      const { accountsByUser } = createLoaders(prisma);

      await Promise.all([
        accountsByUser.load(1),
        accountsByUser.load(1),
        accountsByUser.load(1),
      ]);

      expect(prisma.account.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('transactionsByAccount', () => {
    it('loads the transactions of every account of the batch with one query, children included', async () => {
      prisma.transaction.findMany.mockResolvedValue([
        transaction(1, null, 101),
        transaction(2, 101, 201),
        transaction(3, 201, null),
      ]);
      const { transactionsByAccount } = createLoaders(prisma);

      const [alice, bob] = await Promise.all([
        transactionsByAccount.load(101),
        transactionsByAccount.load(201),
      ]);

      expect(prisma.transaction.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.transaction.findMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { accountToId: { in: [101, 201] } },
            { accountFromId: { in: [101, 201] } },
          ],
        },
        include: { children: true },
        orderBy: { id: 'asc' },
      });
      // A transfer between two accounts of the batch belongs to both.
      expect(alice.map(({ id }) => id)).toEqual([1, 2]);
      expect(bob.map(({ id }) => id)).toEqual([2, 3]);
    });

    it('caches per account, so three fields of one account pay once', async () => {
      prisma.transaction.findMany.mockResolvedValue([]);
      const { transactionsByAccount } = createLoaders(prisma);

      await Promise.all([
        transactionsByAccount.load(101),
        transactionsByAccount.load(101),
      ]);

      expect(prisma.transaction.findMany).toHaveBeenCalledTimes(1);
    });
  });
});
