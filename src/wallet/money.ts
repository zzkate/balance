import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

/** The largest amount a single operation may move. */
export const MAX_AMOUNT = new Prisma.Decimal(1_000_000_000);

/** Plain decimal notation with one to two decimals: no exponent, no sign, no noise. */
const AMOUNT_SYNTAX = /^\d{1,10}(\.\d{1,2})?$/;

/** Anything an exact decimal can be read from. */
export type DecimalValue = Prisma.Decimal | string | number;

const OUT_OF_RANGE = `Amount must be greater than 0 and at most ${MAX_AMOUNT.toString()}, with at most two decimals`;

/** Whether `text` is an amount the API accepts: positive, at most two decimals, within the limit. */
export function isMoneyText(text: unknown): text is string {
  if (typeof text !== 'string' || !AMOUNT_SYNTAX.test(text)) return false;
  const amount = new Prisma.Decimal(text);
  // decimal.js counts zero as positive, so zero is excluded explicitly.
  return amount.greaterThan(0) && amount.lessThanOrEqualTo(MAX_AMOUNT);
}

/**
 * The money an input carries, as an exact decimal. Inputs arrive as text
 * ("12.34"); this is where the text becomes money, and the last check
 * before an amount is used.
 */
export function parseAmount(text: string): Prisma.Decimal {
  if (!isMoneyText(text)) throw new BadRequestException(OUT_OF_RANGE);
  return new Prisma.Decimal(text);
}

/** Money as the API returns it: always two decimals. */
export function formatMoney(amount: DecimalValue): string {
  return new Prisma.Decimal(amount).toFixed(2);
}
