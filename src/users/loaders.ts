import DataLoader from 'dataloader';
import type { Account as AccountRow } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { LedgerEntry } from '../wallet/balance.js';

/**
 * Batch loaders of one GraphQL request. Field resolvers call `load` for
 * every row they see; DataLoader collects the keys of the request and
 * fetches them in one query per list, so `users { accounts { ... } }` costs
 * one query per list instead of one per row.
 */
export interface RequestLoaders {
  /** The accounts of a user. */
  accountsByUser: DataLoader<number, AccountRow[], number>;
  /** The transactions of an account, in either direction, each with its children. */
  transactionsByAccount: DataLoader<number, LedgerEntry[], number>;
}

export function createLoaders(prisma: PrismaService): RequestLoaders {
  return {
    accountsByUser: new DataLoader<number, AccountRow[], number>(
      async (userIds) => {
        const accounts = await prisma.account.findMany({
          where: { userId: { in: [...userIds] } },
          orderBy: { id: 'asc' },
        });
        return userIds.map((userId) =>
          accounts.filter((account) => account.userId === userId),
        );
      },
    ),

    transactionsByAccount: new DataLoader<number, LedgerEntry[], number>(
      async (accountIds) => {
        const entries = await prisma.transaction.findMany({
          where: {
            OR: [
              { accountToId: { in: [...accountIds] } },
              { accountFromId: { in: [...accountIds] } },
            ],
          },
          include: { children: true },
          orderBy: { id: 'asc' },
        });
        return accountIds.map((accountId) =>
          entries.filter(
            (entry) =>
              entry.accountFromId === accountId ||
              entry.accountToId === accountId,
          ),
        );
      },
    ),
  };
}
