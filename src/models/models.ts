import {
  Field,
  InputType,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import {
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Prisma, TransactionStatus } from '../generated/prisma/client.js';
import type {
  Account as AccountRow,
  Transaction as TransactionRow,
} from '../generated/prisma/client.js';
import type {
  LedgerEntry,
  MonthlyStats as MonthlyStatsShape,
} from '../wallet/balance.js';
import { DecimalScalar, IsMoney } from './decimal.scalar.js';

registerEnumType(TransactionStatus, {
  name: 'TransactionStatus',
  description:
    'HELD reserves the money until a child transaction settles it, COMPLETED moves it, FAILED moves nothing.',
});

/** Shared wording: the same thing means the same everywhere in the schema. */
const AMOUNT =
  'How much money, more than 0 and at most 1000000000, with at most two decimals.';
const KEY =
  'Optional key of the request, up to 200 characters. A request repeated with the same key returns the transaction the first one wrote and changes nothing.';
const ACCOUNT_AFTER =
  'The account right after the operation. Its other fields are resolved as for a query.';

@ObjectType({ description: 'A person who owns accounts, found by `name`.' })
export class User {
  @Field({ description: 'The identifier of the user.' })
  id!: number;

  @Field({ description: 'The unique name of the user.' })
  name!: string;

  /** Rows loaded per request through DataLoader by `UsersResolver`. */
  @Field(() => [Account], { description: 'Every account of the user.' })
  accounts!: AccountRow[];
}

@ObjectType({
  description:
    'An account in one currency. Money is exact: an amount has at most two decimals.',
})
export class Account {
  @Field({ description: 'The identifier of the account.' })
  id!: number;

  @Field({ description: 'The user the account belongs to.' })
  userId!: number;

  @Field({
    description:
      'The currency of the account, as a three-letter code such as USD.',
  })
  currency!: string;

  /** The money the account holds, stored in the column of the same name. */
  @Field(() => DecimalScalar, {
    description:
      'The money the account holds: completed incoming minus completed outgoing transactions.',
  })
  balance!: Prisma.Decimal;

  /** Derived from the account's transactions by `AccountsResolver`. */
  @Field(() => DecimalScalar, {
    description:
      'The money that may still be spent: `balance` minus outgoing HELD transactions that have no child yet.',
  })
  available!: Prisma.Decimal;

  /** Derived from the account's transactions by `AccountsResolver`. */
  @Field(() => [Transaction], {
    description: 'Every transaction of the account, newest first.',
  })
  transactions!: LedgerEntry[];

  /** Derived from the account's transactions by `AccountsResolver`. */
  @Field(() => [MonthlyStats], {
    description:
      'Income, expense and transaction count by month, oldest first.',
  })
  monthlyStats!: MonthlyStatsShape[];
}

@ObjectType({
  description:
    'One entry of the ledger: a deposit, a withdrawal or a transfer.',
})
export class Transaction {
  @Field({ description: 'The identifier of the transaction.' })
  id!: number;

  @Field(() => String, {
    nullable: true,
    description:
      'The key the client sent with the request that created it, if any. A request repeated with the same key returns this transaction instead of creating another.',
  })
  idempotencyKey!: string | null;

  @Field(() => Number, {
    nullable: true,
    description: 'The account the money left. Absent for a deposit.',
  })
  accountFromId!: number | null;

  @Field(() => Number, {
    nullable: true,
    description: 'The account the money entered. Absent for a withdrawal.',
  })
  accountToId!: number | null;

  @Field(() => DecimalScalar, {
    description: 'The money moved, with two decimals.',
  })
  amount!: Prisma.Decimal;

  @Field(() => TransactionStatus, {
    description:
      'HELD reserves the money, COMPLETED moves it, FAILED moves nothing.',
  })
  status!: TransactionStatus;

  @Field(() => Number, {
    nullable: true,
    description:
      'The transaction this one settles. A completed child captures a hold, a failed child releases it.',
  })
  parentId!: number | null;

  @Field({ description: 'When the transaction was created, in UTC.' })
  createdAt!: Date;
}

@ObjectType({
  description:
    'Income, expense and number of transactions of an account in one UTC month.',
})
export class MonthlyStats {
  /** `YYYY-MM`, in UTC */
  @Field({ description: 'The month, written as YYYY-MM, in UTC.' })
  month!: string;

  @Field(() => DecimalScalar, {
    description:
      'Completed deposits from outside the system. Transfers from other accounts are not income.',
  })
  income!: Prisma.Decimal;

  @Field(() => DecimalScalar, {
    description:
      'Every completed outgoing transaction, withdrawals and transfers alike. Refunds are not deducted.',
  })
  expense!: Prisma.Decimal;

  @Field({
    description:
      'The completed transactions of the account in that month, in both directions.',
  })
  count!: number;
}

@InputType({
  description: 'Money entering an account from outside the system.',
})
export class DepositInput {
  @Field({ description: 'The account that receives the money.' })
  @IsInt()
  @Min(1)
  accountId!: number;

  @Field(() => DecimalScalar, { description: AMOUNT })
  @IsMoney()
  amount!: string;

  @Field(() => String, { nullable: true, description: KEY })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

@InputType({
  description:
    'Money leaving an account. Refused with BAD_REQUEST when `available` is below the amount.',
})
export class WithdrawInput {
  @Field({ description: 'The account the money leaves.' })
  @IsInt()
  @Min(1)
  accountId!: number;

  @Field(() => DecimalScalar, { description: AMOUNT })
  @IsMoney()
  amount!: string;

  @Field(() => String, { nullable: true, description: KEY })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

@InputType({
  description:
    'Money moving from one account to another. Both accounts must have the same currency.',
})
export class TransferInput {
  @Field({ description: 'The account the money leaves.' })
  @IsInt()
  @Min(1)
  fromAccountId!: number;

  @Field({ description: 'The account the money enters.' })
  @IsInt()
  @Min(1)
  toAccountId!: number;

  @Field(() => DecimalScalar, { description: AMOUNT })
  @IsMoney()
  amount!: string;

  @Field(() => String, { nullable: true, description: KEY })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

const WRITTEN =
  'The transaction written, or the one an earlier request with the same key wrote.';

@ObjectType({ description: 'The outcome of a deposit.' })
export class DepositResult {
  @Field(() => Account, { description: ACCOUNT_AFTER })
  account!: AccountRow;

  @Field(() => Transaction, { description: WRITTEN })
  transaction!: TransactionRow;
}

@ObjectType({ description: 'The outcome of a withdrawal.' })
export class WithdrawResult {
  @Field(() => Account, { description: ACCOUNT_AFTER })
  account!: AccountRow;

  @Field(() => Transaction, { description: WRITTEN })
  transaction!: TransactionRow;
}

@ObjectType({ description: 'The outcome of a transfer.' })
export class TransferResult {
  @Field(() => Transaction, { description: WRITTEN })
  transaction!: TransactionRow;

  @Field(() => Account, {
    description: 'The source account right after the transfer.',
  })
  fromAccount!: AccountRow;

  @Field(() => Account, {
    description: 'The destination account right after the transfer.',
  })
  toAccount!: AccountRow;
}
