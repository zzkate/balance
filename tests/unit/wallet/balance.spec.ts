import { describe, expect, it } from '@jest/globals';
import { Prisma } from '../../../src/generated/prisma/client.js';
import type { Transaction } from '../../../src/generated/prisma/client.js';
import {
  availableFrom,
  computeMonthlyStats,
  newestFirst,
  outgoingOf,
  type LedgerEntry,
} from '../../../src/wallet/balance.js';

const dec = (text: string) => new Prisma.Decimal(text);

let nextId = 1;

/** A transaction with every column set; overrides win. */
function tx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: nextId++,
    idempotencyKey: null,
    accountFromId: null,
    accountToId: null,
    amount: dec('1'),
    status: 'COMPLETED',
    parentId: null,
    createdAt: new Date('2026-06-15T12:00:00Z'),
    ...overrides,
  };
}

/** A ledger entry: a transaction with the transactions that settle it. */
function entry(
  overrides: Partial<Transaction> = {},
  children: Transaction[] = [],
): LedgerEntry {
  return { ...tx(overrides), children };
}

describe('outgoingOf', () => {
  it('keeps only the transactions that take money out of the account', () => {
    const out = entry({ accountFromId: 1, accountToId: 2 });
    const incoming = entry({ accountToId: 1 });
    const elsewhere = entry({ accountFromId: 3, accountToId: 4 });

    expect(outgoingOf(1, [out, incoming, elsewhere])).toEqual([out]);
  });
});

describe('availableFrom', () => {
  const account = 1;

  it('is the balance without holds', () => {
    expect(
      availableFrom(account, dec('100'), [
        entry({ accountToId: 1, amount: dec('100') }),
      ]).toFixed(2),
    ).toBe('100.00');
  });

  it('subtracts outgoing holds that are still open', () => {
    const available = availableFrom(account, dec('100'), [
      entry({ accountFromId: 1, amount: dec('30'), status: 'HELD' }),
      entry({ accountFromId: 1, amount: dec('20.5'), status: 'HELD' }),
    ]);

    expect(available.toFixed(2)).toBe('49.50');
  });

  it('releases a hold once it has a child, captured or failed', () => {
    // As the account loads them: the capture is an outgoing transaction in its own right.
    const capture = entry({ id: 2, accountFromId: 1, amount: dec('64.5') });
    const voided = entry({ id: 4, amount: dec('25'), status: 'FAILED' });

    const available = availableFrom(account, dec('35.5'), [
      entry({ id: 1, accountFromId: 1, amount: dec('80'), status: 'HELD' }, [
        capture,
      ]),
      entry({ id: 3, accountFromId: 1, amount: dec('25'), status: 'HELD' }, [
        voided,
      ]),
    ]);

    expect(available.toFixed(2)).toBe('35.50');
  });

  it('does not count an incoming hold', () => {
    const available = availableFrom(account, dec('0'), [
      entry({ accountToId: 1, amount: dec('1000'), status: 'HELD' }),
    ]);

    expect(available.toFixed(2)).toBe('0.00');
  });

  it('is exact where floating point is not', () => {
    const available = availableFrom(account, dec('0.30'), [
      entry({ accountFromId: 1, amount: dec('0.1'), status: 'HELD' }),
    ]);

    expect(available.toFixed(2)).toBe('0.20');
  });

  it('ignores the holds of other accounts', () => {
    const available = availableFrom(account, dec('10'), [
      entry({
        accountFromId: 2,
        accountToId: 1,
        amount: dec('99'),
        status: 'HELD',
      }),
    ]);

    expect(available.toFixed(2)).toBe('10.00');
  });
});

describe('computeMonthlyStats', () => {
  const account = 1;

  it('returns nothing without transactions', () => {
    expect(computeMonthlyStats(account, [])).toEqual([]);
  });

  it('groups by UTC month, oldest first', () => {
    // 23:30 at UTC-5 on January 31 is February in UTC.
    const stats = computeMonthlyStats(account, [
      entry({
        accountToId: 1,
        amount: dec('10'),
        createdAt: new Date('2026-01-31T23:30:00-05:00'),
      }),
      entry({
        accountToId: 1,
        amount: dec('20'),
        createdAt: new Date('2026-03-01T00:00:00Z'),
      }),
      entry({
        accountFromId: 1,
        amount: dec('5'),
        createdAt: new Date('2026-02-10T00:00:00Z'),
      }),
    ]);

    expect(stats.map(({ month }) => month)).toEqual(['2026-02', '2026-03']);
    expect(stats[0]).toEqual({
      month: '2026-02',
      income: dec('10'),
      expense: dec('5'),
      count: 2,
    });
  });

  it('counts deposits as income and every outgoing transaction as expense', () => {
    const [stats] = computeMonthlyStats(account, [
      entry({ accountToId: 1, amount: dec('100') }),
      entry({ accountToId: 1, accountFromId: 2, amount: dec('40') }),
      entry({ accountFromId: 1, accountToId: 2, amount: dec('15') }),
      entry({ accountFromId: 1, amount: dec('7') }),
    ]);

    expect(stats).toEqual({
      month: '2026-06',
      income: dec('100'),
      expense: dec('22'),
      count: 4,
    });
  });

  it('skips transactions that are not completed or belong to other accounts', () => {
    expect(
      computeMonthlyStats(account, [
        entry({ accountToId: 1, amount: dec('100'), status: 'HELD' }),
        entry({ accountFromId: 1, amount: dec('100'), status: 'FAILED' }),
        entry({ accountFromId: 2, accountToId: 3, amount: dec('100') }),
      ]),
    ).toEqual([]);
  });

  it('sums exactly', () => {
    const [stats] = computeMonthlyStats(account, [
      entry({ accountToId: 1, amount: dec('0.1') }),
      entry({ accountToId: 1, amount: dec('0.2') }),
      entry({ accountFromId: 1, amount: dec('0.1') }),
      entry({ accountFromId: 1, amount: dec('0.1') }),
    ]);

    expect(stats.income.toFixed(2)).toBe('0.30');
    expect(stats.expense.toFixed(2)).toBe('0.20');
  });
});

describe('newestFirst', () => {
  it('sorts by creation time, newest first, and does not mutate the input', () => {
    const oldest = entry({
      id: 1,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    const newest = entry({
      id: 2,
      createdAt: new Date('2026-03-01T00:00:00Z'),
    });
    const input = [oldest, newest];

    expect(newestFirst(input)).toEqual([newest, oldest]);
    expect(input).toEqual([oldest, newest]);
  });

  it('breaks ties by id, highest first', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const low = entry({ id: 1, createdAt: at });
    const high = entry({ id: 2, createdAt: at });

    expect(newestFirst([low, high])).toEqual([high, low]);
  });
});
