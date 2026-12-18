import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Prisma } from '../generated/prisma/client.js';
import type { Account as AccountRow } from '../generated/prisma/client.js';
import { Loaders } from '../common/loaders.decorator.js';
import { Account, MonthlyStats, Transaction } from '../models/models.js';
import { DecimalScalar } from '../models/decimal.scalar.js';
import type { RequestLoaders } from './loaders.js';
import {
  availableFrom,
  computeMonthlyStats,
  newestFirst,
  type LedgerEntry,
  type MonthlyStats as MonthlyStatsShape,
} from '../wallet/balance.js';

/**
 * The fields of an account that derive from its transactions. All three read
 * the same batch loader, so a request pays for the transactions once.
 */
@Resolver(() => Account)
export class AccountsResolver {
  @ResolveField(() => DecimalScalar)
  async available(
    @Parent() account: AccountRow,
    @Loaders() loaders: RequestLoaders,
  ): Promise<Prisma.Decimal> {
    const entries = await loaders.transactionsByAccount.load(account.id);
    return availableFrom(account.id, account.balance, entries);
  }

  /** Newest first. */
  @ResolveField(() => [Transaction])
  async transactions(
    @Parent() account: AccountRow,
    @Loaders() loaders: RequestLoaders,
  ): Promise<LedgerEntry[]> {
    return newestFirst(await loaders.transactionsByAccount.load(account.id));
  }

  /** By UTC month, oldest first. */
  @ResolveField(() => [MonthlyStats])
  async monthlyStats(
    @Parent() account: AccountRow,
    @Loaders() loaders: RequestLoaders,
  ): Promise<MonthlyStatsShape[]> {
    return computeMonthlyStats(
      account.id,
      await loaders.transactionsByAccount.load(account.id),
    );
  }
}
