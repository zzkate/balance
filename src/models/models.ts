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

/** Money values are exact decimals end to end. */
type Decimal = Prisma.Decimal;
import { DecimalScalar, IsMoney } from './decimal.scalar.js';

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class User {
  @Field()
  id!: number;

  @Field()
  name!: string;

  /** Rows loaded per request through DataLoader by `UsersResolver`. */
  @Field(() => [Account])
  accounts!: AccountRow[];
}

@ObjectType()
export class Account {
  @Field()
  id!: number;

  @Field()
  userId!: number;

  @Field()
  currency!: string;

  /** The money the account holds, stored in the column of the same name. */
  @Field(() => DecimalScalar)
  balance!: Decimal;

  /** Derived from the account's transactions by `AccountsResolver`. */
  @Field(() => DecimalScalar)
  available!: Decimal;

  /** Derived from the account's transactions by `AccountsResolver`. */
  @Field(() => [Transaction])
  transactions!: LedgerEntry[];

  /** Derived from the account's transactions by `AccountsResolver`. */
  @Field(() => [MonthlyStats])
  monthlyStats!: MonthlyStatsShape[];
}

@ObjectType()
export class Transaction {
  @Field()
  id!: number;

  @Field(() => String, { nullable: true })
  idempotencyKey!: string | null;

  @Field(() => Number, { nullable: true })
  accountFromId!: number | null;

  @Field(() => Number, { nullable: true })
  accountToId!: number | null;

  @Field(() => DecimalScalar)
  amount!: Decimal;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => Number, { nullable: true })
  parentId!: number | null;

  @Field()
  createdAt!: Date;
}

@ObjectType()
export class MonthlyStats {
  /** `YYYY-MM`, in UTC */
  @Field()
  month!: string;

  @Field(() => DecimalScalar)
  income!: Decimal;

  @Field(() => DecimalScalar)
  expense!: Decimal;

  @Field()
  count!: number;
}

@InputType()
export class DepositInput {
  @Field()
  @IsInt()
  @Min(1)
  accountId!: number;

  /** Money as sent, e.g. "12.34"; the wallet service parses it into an exact decimal. */
  @Field(() => DecimalScalar)
  @IsMoney()
  amount!: string;

  /** Client-chosen key of the request: a repeated key returns the first transaction. */
  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

@InputType()
export class WithdrawInput {
  @Field()
  @IsInt()
  @Min(1)
  accountId!: number;

  /** Money as sent, e.g. "12.34"; the wallet service parses it into an exact decimal. */
  @Field(() => DecimalScalar)
  @IsMoney()
  amount!: string;

  /** Client-chosen key of the request: a repeated key returns the first transaction. */
  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

@InputType()
export class TransferInput {
  @Field()
  @IsInt()
  @Min(1)
  fromAccountId!: number;

  @Field()
  @IsInt()
  @Min(1)
  toAccountId!: number;

  /** Money as sent, e.g. "12.34"; the wallet service parses it into an exact decimal. */
  @Field(() => DecimalScalar)
  @IsMoney()
  amount!: string;

  /** Client-chosen key of the request: a repeated key returns the first transaction. */
  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

@ObjectType()
export class DepositResult {
  /** The account after the operation; its other fields are resolved as for a query. */
  @Field(() => Account)
  account!: AccountRow;

  @Field(() => Transaction)
  transaction!: TransactionRow;
}

@ObjectType()
export class WithdrawResult {
  @Field(() => Account)
  account!: AccountRow;

  @Field(() => Transaction)
  transaction!: TransactionRow;
}

@ObjectType()
export class TransferResult {
  @Field(() => Transaction)
  transaction!: TransactionRow;

  @Field(() => Account)
  fromAccount!: AccountRow;

  @Field(() => Account)
  toAccount!: AccountRow;
}
