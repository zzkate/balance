import { describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../../../src/generated/prisma/client.js';
import {
  formatMoney,
  isMoneyText,
  parseAmount,
} from '../../../src/wallet/money.js';
import { failureOf } from '../../helpers.js';

describe('isMoneyText', () => {
  it.each(['0.01', '1', '12.3', '12.34', '1000000000', '0000012.30'])(
    'accepts "%s"',
    (text) => {
      expect(isMoneyText(text)).toBe(true);
    },
  );

  it.each([
    ['zero', '0'],
    ['zero with decimals', '0.00'],
    ['negative', '-1'],
    ['three decimals', '1.005'],
    ['above the limit', '1000000000.01'],
    ['exponent notation', '1e3'],
    ['surrounding space', ' 1'],
    ['text', 'abc'],
    ['empty', ''],
    ['not a string', 12.34],
    ['not a string', null],
  ])('rejects %s (%s)', (_label, text) => {
    expect(isMoneyText(text)).toBe(false);
  });
});

describe('parseAmount', () => {
  it('reads the text into the exact decimal', () => {
    expect(
      parseAmount('0.1').plus(parseAmount('0.2')).eq(parseAmount('0.3')),
    ).toBe(true);
    expect(parseAmount('12.345'.slice(0, 4)).toFixed(2)).toBe('12.30');
  });

  it('answers 400 for text that is not an amount', async () => {
    const failure = await failureOf(() => parseAmount('1.005'));

    expect(failure).toBeInstanceOf(BadRequestException);
    expect(failure.message).toBe(
      'Amount must be greater than 0 and at most 1000000000, with at most two decimals',
    );
  });

  it('returns a Prisma Decimal, which the client accepts as a field value', () => {
    expect(parseAmount('5')).toBeInstanceOf(Prisma.Decimal);
  });
});

describe('formatMoney', () => {
  it.each([
    ['a Decimal', new Prisma.Decimal('1.5'), '1.50'],
    ['text', '12.3', '12.30'],
    ['a number', 7, '7.00'],
    ['an integer Decimal', new Prisma.Decimal(0), '0.00'],
  ])('writes %s with two decimals', (_label, amount, text) => {
    expect(formatMoney(amount)).toBe(text);
  });
});
