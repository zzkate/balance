import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TransactionStatus } from '../generated/prisma/client.js';
import type {
  Account as AccountRow,
  Transaction as TransactionRow,
} from '../generated/prisma/client.js';
import {
  DepositInput,
  DepositResult,
  TransferInput,
  TransferResult,
  WithdrawInput,
  WithdrawResult,
} from '../models/models.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { parseAmount, formatMoney, type DecimalValue } from './money.js';

/** The database constraint that refuses a negative balance. */
const BALANCE_CONSTRAINT = 'accounts_balance_non_negative';

/**
 * Under a burst, operations queue on the row locks they wait for. Give the
 * ones at the back time to get a connection and to run.
 */
const TRANSACTION = { maxWait: 20_000, timeout: 30_000 };

/** An account row as a mutation reads it after locking it. */
interface LockedAccount {
  id: number;
  currency: string;
  balance: Prisma.Decimal;
}

/** One change to a stored balance. */
interface Change {
  accountId: number;
  direction: 'increment' | 'decrement';
  amount: Prisma.Decimal;
}

/** What the operation writes, decided once its accounts are locked. */
interface Write {
  changes: Change[];
  entry: Prisma.TransactionUncheckedCreateInput;
}

type Plan = (
  accounts: Map<number, LockedAccount>,
  tx: Prisma.TransactionClient,
) => Write | Promise<Write>;

/** An operation's outcome: the transaction and the affected accounts, by id. */
export interface Committed {
  transaction: TransactionRow;
  accounts: Map<number, AccountRow>;
}

/**
 * Deposit, withdrawal and transfer. Every operation runs as one database
 * transaction that locks the rows of its accounts first, so that two
 * concurrent operations on the same account, from any replica, run one
 * after the other and the second one sees the balance the first one left.
 * Nothing about balances is kept in the process.
 */
@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  async deposit(input: DepositInput): Promise<DepositResult> {
    const { accountId } = input;
    const amount = parseAmount(input.amount);

    const committed = await this.commit(
      [accountId],
      input.idempotencyKey,
      () => ({
        changes: [{ accountId, direction: 'increment', amount }],
        entry: {
          idempotencyKey: input.idempotencyKey,
          accountToId: accountId,
          amount,
          status: TransactionStatus.COMPLETED,
          createdAt: new Date(),
        },
      }),
    );
    return {
      transaction: committed.transaction,
      account: account(committed, accountId),
    };
  }

  async withdraw(input: WithdrawInput): Promise<WithdrawResult> {
    const { accountId } = input;
    const amount = parseAmount(input.amount);

    const committed = await this.commit(
      [accountId],
      input.idempotencyKey,
      async (accounts, tx) => {
        await this.assertWithdrawable(tx, locked(accounts, accountId), amount);
        return {
          changes: [{ accountId, direction: 'decrement', amount }],
          entry: {
            idempotencyKey: input.idempotencyKey,
            accountFromId: accountId,
            amount,
            status: TransactionStatus.COMPLETED,
            createdAt: new Date(),
          },
        };
      },
    );
    return {
      transaction: committed.transaction,
      account: account(committed, accountId),
    };
  }

  async transfer(input: TransferInput): Promise<TransferResult> {
    const { fromAccountId, toAccountId } = input;
    const amount = parseAmount(input.amount);
    if (fromAccountId === toAccountId) {
      throw new BadRequestException(
        'Source and destination accounts must differ',
      );
    }

    const committed = await this.commit(
      [fromAccountId, toAccountId],
      input.idempotencyKey,
      async (accounts, tx) => {
        const source = locked(accounts, fromAccountId);
        const target = locked(accounts, toAccountId);
        if (source.currency !== target.currency) {
          throw new BadRequestException(
            `Currency mismatch: account ${fromAccountId} is ${source.currency}, account ${toAccountId} is ${target.currency}`,
          );
        }
        await this.assertWithdrawable(tx, source, amount);
        return {
          changes: [
            { accountId: fromAccountId, direction: 'decrement', amount },
            { accountId: toAccountId, direction: 'increment', amount },
          ],
          entry: {
            idempotencyKey: input.idempotencyKey,
            accountFromId: fromAccountId,
            accountToId: toAccountId,
            amount,
            status: TransactionStatus.COMPLETED,
            createdAt: new Date(),
          },
        };
      },
    );
    return {
      transaction: committed.transaction,
      fromAccount: account(committed, fromAccountId),
      toAccount: account(committed, toAccountId),
    };
  }

  /**
   * Runs an operation as a single transaction: lock the accounts, skip it if
   * the idempotency key was used, otherwise change the balances and append
   * the transaction, all or nothing.
   */
  private async commit(
    accountIds: readonly number[],
    idempotencyKey: string | undefined,
    plan: Plan,
  ): Promise<Committed> {
    // One lock order everywhere: ascending id. Two operations naming the same
    // accounts in different roles then never wait for each other.
    const ids = [...new Set(accountIds)].sort((a, b) => a - b);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const accounts = await this.lock(tx, ids);

        const replay = idempotencyKey
          ? await tx.transaction.findUnique({ where: { idempotencyKey } })
          : null;
        if (replay)
          return { transaction: replay, accounts: await this.load(tx, ids) };

        const { changes, entry } = await plan(accounts, tx);
        const updated = new Map<number, AccountRow>();
        for (const { accountId, direction, amount } of changes) {
          const balance =
            direction === 'increment'
              ? { increment: amount }
              : { decrement: amount };
          updated.set(
            accountId,
            await tx.account.update({
              where: { id: accountId },
              data: { balance },
            }),
          );
        }
        return {
          transaction: await tx.transaction.create({ data: entry }),
          accounts: updated,
        };
      }, TRANSACTION);
    } catch (error) {
      return this.recover(error, ids, idempotencyKey);
    }
  }

  /**
   * Locks every account row with `SELECT ... FOR UPDATE`, one statement per
   * account in the given (ascending) order. A row locked by another
   * transaction is waited for; what comes back is then the committed version.
   */
  private async lock(
    tx: Prisma.TransactionClient,
    ids: readonly number[],
  ): Promise<Map<number, LockedAccount>> {
    const accounts = new Map<number, LockedAccount>();

    for (const id of ids) {
      const rows = await tx.$queryRaw<
        { id: number; currency: string; balance: DecimalValue }[]
      >`
        SELECT "id", "currency", "balance" FROM "accounts" WHERE "id" = ${id} FOR UPDATE
      `;
      if (rows[0]) {
        accounts.set(id, {
          id: rows[0].id,
          currency: rows[0].currency,
          balance: new Prisma.Decimal(rows[0].balance),
        });
      }
    }

    const missing = ids.filter((id) => !accounts.has(id));
    if (missing.length > 0)
      throw new NotFoundException(`Account ${missing.join(', ')} not found`);
    return accounts;
  }

  /**
   * Throws unless `available` covers the amount. `available` is the stored
   * balance minus the money held by open outgoing holds. The database
   * constraint is the last line of defence behind this check.
   */
  private async assertWithdrawable(
    tx: Prisma.TransactionClient,
    account: LockedAccount,
    amount: Prisma.Decimal,
  ): Promise<void> {
    const held = await tx.transaction.aggregate({
      where: {
        accountFromId: account.id,
        status: TransactionStatus.HELD,
        children: { none: {} },
      },
      _sum: { amount: true },
    });
    const available = account.balance.minus(held._sum.amount ?? 0);
    if (available.lessThan(amount)) {
      throw new BadRequestException(
        `Insufficient funds: available ${formatMoney(available)}, requested ${formatMoney(amount)}`,
      );
    }
  }

  private async load(
    client: Pick<PrismaService, 'account'>,
    ids: readonly number[],
  ): Promise<Map<number, AccountRow>> {
    const rows = await client.account.findMany({
      where: { id: { in: [...ids] } },
    });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * Explains the two ways a transaction can fail after its checks passed.
   * Both are ordinary outcomes of concurrency, not server errors.
   */
  private async recover(
    error: unknown,
    ids: number[],
    idempotencyKey?: string,
  ): Promise<Committed> {
    // A request with the same key, on its way through another set of
    // locks, inserted first: the unique index on the key let it win.
    const winner =
      idempotencyKey && isUniqueViolation(error)
        ? await this.prisma.transaction.findUnique({
            where: { idempotencyKey },
          })
        : null;
    if (winner)
      return {
        transaction: winner,
        accounts: await this.load(this.prisma, ids),
      };

    // The CHECK constraint rejected the balance (Prisma P2039, PostgreSQL
    // 23514): the code's own check was skipped or lost a race, which is
    // exactly what the constraint is for.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2039' &&
      error.message.includes(BALANCE_CONSTRAINT)
    ) {
      throw new BadRequestException('Insufficient funds');
    }
    throw error;
  }
}

/** The account as the operation left it. */
function account(committed: Committed, accountId: number): AccountRow {
  const row = committed.accounts.get(accountId);
  if (!row) throw new Error(`Operation did not return account ${accountId}`);
  return row;
}

/** A locked account. `lock` has already answered 404 for any that is missing. */
function locked(
  accounts: Map<number, LockedAccount>,
  accountId: number,
): LockedAccount {
  const row = accounts.get(accountId);
  if (!row) throw new Error(`Account ${accountId} was not locked`);
  return row;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
