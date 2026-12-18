import { Prisma, TransactionStatus } from '../generated/prisma/client.js';
import type { Transaction as TransactionRow } from '../generated/prisma/client.js';

/**
 * Money rules of the wallet, as pure functions. They are used by the GraphQL
 * field resolvers that derive `available` and `monthlyStats`.
 */

/** A transaction together with the transactions that settle it. */
export type LedgerEntry = TransactionRow & { children: TransactionRow[] };

export interface MonthlyStats {
  month: string;
  income: Prisma.Decimal;
  expense: Prisma.Decimal;
  count: number;
}

/** Transactions of an account that take money out of it. */
export function outgoingOf(
  accountId: number,
  entries: readonly LedgerEntry[],
): LedgerEntry[] {
  return entries.filter((entry) => entry.accountFromId === accountId);
}

/**
 * What the account may still spend: its balance minus the money reserved by
 * outgoing `HELD` transactions that are still open, i.e. that have no child.
 * A child settles a hold (`COMPLETED`: captured and already part of the
 * balance, `FAILED`: released). Incoming holds reserve nothing: money that
 * has not arrived cannot be spent.
 */
export function availableFrom(
  accountId: number,
  balance: Prisma.Decimal,
  entries: readonly LedgerEntry[],
): Prisma.Decimal {
  const reserved = outgoingOf(accountId, entries)
    .filter(
      (entry) =>
        entry.status === TransactionStatus.HELD && entry.children.length === 0,
    )
    .reduce((sum, entry) => sum.plus(entry.amount), new Prisma.Decimal(0));
  return balance.minus(reserved);
}

/**
 * Monthly income, expense and transaction count of an account, by UTC month.
 *
 * Income is new money entering from outside the system (completed deposits);
 * transfers from other accounts are not income. Expense is every completed
 * outgoing transaction, withdrawals and transfers alike, so a transfer
 * between two accounts of the same user is an expense of the source account.
 * The stats are kept per account and so never mix currencies.
 */
export function computeMonthlyStats(
  accountId: number,
  entries: readonly LedgerEntry[],
): MonthlyStats[] {
  const months = new Map<string, MonthlyStats>();

  for (const entry of entries) {
    if (
      entry.status !== TransactionStatus.COMPLETED ||
      (entry.accountFromId !== accountId && entry.accountToId !== accountId)
    ) {
      continue;
    }

    const month = entry.createdAt.toISOString().slice(0, 7);
    const stats = months.get(month) ?? {
      month,
      income: new Prisma.Decimal(0),
      expense: new Prisma.Decimal(0),
      count: 0,
    };

    if (entry.accountToId === accountId && entry.accountFromId === null) {
      stats.income = stats.income.plus(entry.amount);
    }
    if (entry.accountFromId === accountId)
      stats.expense = stats.expense.plus(entry.amount);
    stats.count += 1;
    months.set(month, stats);
  }

  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Newest first; ties are broken by id so the order is stable. */
export function newestFirst<T extends TransactionRow>(
  entries: readonly T[],
): T[] {
  return [...entries].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
  );
}
