import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import {
  Prisma,
  TransactionStatus,
} from '../../../src/generated/prisma/client.js';
import type {
  Account,
  Transaction,
} from '../../../src/generated/prisma/client.js';
import { PrismaService } from '../../../src/prisma/prisma.service.js';
import { WalletService } from '../../../src/wallet/wallet.service.js';
import { failureOf } from '../../helpers.js';

const NOW = new Date('2026-12-18T10:00:00Z');
const dec = (text: string) => new Prisma.Decimal(text);

/** The part of an aggregate the service reads. */
interface Holds {
  _sum: { amount: Prisma.Decimal | null };
}

type Interactive = (
  work: (tx: Prisma.TransactionClient) => Promise<unknown>,
) => Promise<unknown>;

/** An account row as `SELECT ... FOR UPDATE` returns it. */
function lockedRow(id: number, balance: string, currency = 'USD') {
  return { id, currency, balance };
}

/** An account row as the client returns it after an update. */
function accountRow(id: number, balance: string, currency = 'USD'): Account {
  return { id, userId: 10, currency, balance: dec(balance) };
}

const stored: Transaction = {
  id: 70,
  idempotencyKey: 'key-1',
  accountFromId: null,
  accountToId: 1,
  amount: dec('5'),
  status: 'COMPLETED',
  parentId: null,
  createdAt: new Date('2026-12-17T09:00:00Z'),
};

const created: Transaction = {
  id: 71,
  idempotencyKey: null,
  accountFromId: 1,
  accountToId: null,
  amount: dec('40'),
  status: 'COMPLETED',
  parentId: null,
  createdAt: NOW,
};

describe('WalletService', () => {
  let prisma: DeepMockProxy<PrismaService>;
  let wallet: WalletService;

  /**
   * The accounts the row locks find, one `SELECT ... FOR UPDATE` per
   * account in ascending id order. A bare number is an account that does
   * not exist.
   */
  function givenLocks(...rows: Array<ReturnType<typeof lockedRow> | number>) {
    prisma.$queryRaw.mockReset();
    const byId = new Map(
      rows
        .filter(
          (row): row is ReturnType<typeof lockedRow> => typeof row !== 'number',
        )
        .map((row) => [row.id, row]),
    );
    for (const id of [...rows]
      .map((row) => (typeof row === 'number' ? row : row.id))
      .sort((a, b) => a - b)) {
      const row = byId.get(id);
      prisma.$queryRaw.mockResolvedValueOnce(row ? [row] : []);
    }
  }

  /** The account rows `update` returns, in call order. */
  function givenUpdates(...rows: Account[]) {
    prisma.account.update.mockReset();
    for (const row of rows) prisma.account.update.mockResolvedValueOnce(row);
  }

  /** Open outgoing holds, added up, for every account. */
  function givenHolds(amount: string) {
    const aggregate = prisma.transaction.aggregate as unknown as jest.Mock<
      () => Promise<Holds>
    >;
    aggregate.mockResolvedValue({ _sum: { amount: dec(amount) } });
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    prisma = mockDeep<PrismaService>();

    // The interactive transaction is carried out on the same mock it started on.
    const run = prisma.$transaction as unknown as jest.Mock<Interactive>;
    run.mockImplementation((work) =>
      work(prisma as unknown as Prisma.TransactionClient),
    );

    givenHolds('0');
    prisma.transaction.findUnique.mockResolvedValue(null);
    prisma.transaction.create.mockResolvedValue(created);
    prisma.account.findMany.mockResolvedValue([accountRow(1, '0.00')]);
    wallet = new WalletService(prisma);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** The SQL of the n-th row lock, with its parameters inlined. */
  function sqlOf(call: number): string {
    const [template, ...values] = prisma.$queryRaw.mock.calls[call];
    const parts: readonly string[] = template as readonly string[];
    return parts.reduce(
      (sql, part, index) => `${sql}${part}${String(values[index] ?? '')}`,
      '',
    );
  }

  describe('amount validation', () => {
    it.each([
      '0',
      '0.00',
      '-1',
      '1.005',
      '1000000000.01',
      'abc',
      '1e3',
      ' 1',
      '',
    ])('rejects "%s" before touching the database', async (amount) => {
      const failure = await failureOf(() =>
        wallet.deposit({ accountId: 1, amount }),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toBe(
        'Amount must be greater than 0 and at most 1000000000, with at most two decimals',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('validates the amount of every operation the same way', async () => {
      await failureOf(() => wallet.withdraw({ accountId: 1, amount: '0' }));
      await failureOf(() =>
        wallet.transfer({ fromAccountId: 1, toAccountId: 2, amount: '0' }),
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('accepts the smallest and the largest amount', async () => {
      givenLocks(lockedRow(1, '0.01'), lockedRow(1, '0.02'));
      givenUpdates(accountRow(1, '0.02'), accountRow(1, '1000000000.02'));

      await wallet.deposit({ accountId: 1, amount: '0.01' });
      await wallet.deposit({ accountId: 1, amount: '1000000000' });

      expect(prisma.account.update).toHaveBeenCalledTimes(2);
    });
  });

  describe('deposit', () => {
    it('locks the row, increments the balance and records the transaction once', async () => {
      givenLocks(lockedRow(1, '5.25'));
      givenUpdates(accountRow(1, '15.75'));

      const result = await wallet.deposit({
        accountId: 1,
        amount: '10.50',
        idempotencyKey: 'key-1',
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(sqlOf(0)).toContain('FOR UPDATE');
      expect(prisma.$queryRaw.mock.calls[0]).toEqual([
        expect.arrayContaining([
          expect.stringContaining(
            'SELECT "id", "currency", "balance" FROM "accounts"',
          ),
        ]),
        1,
      ]);
      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { balance: { increment: dec('10.50') } },
      });
      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: {
          idempotencyKey: 'key-1',
          accountToId: 1,
          amount: dec('10.50'),
          status: TransactionStatus.COMPLETED,
          createdAt: NOW,
        },
      });
      expect(result.account.balance.toFixed(2)).toBe('15.75');
    });
  });

  describe('withdraw', () => {
    it('locks the row, decrements the balance and records the transaction once', async () => {
      givenLocks(lockedRow(1, '10.00'));
      givenUpdates(accountRow(1, '6.00'));

      const result = await wallet.withdraw({ accountId: 1, amount: '4' });

      expect(sqlOf(0)).toContain('FOR UPDATE');
      expect(prisma.account.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { balance: { decrement: dec('4') } },
      });
      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: {
          idempotencyKey: undefined,
          accountFromId: 1,
          amount: dec('4'),
          status: TransactionStatus.COMPLETED,
          createdAt: NOW,
        },
      });
      expect(result.account.balance.toFixed(2)).toBe('6.00');
    });

    it('rejects a withdrawal above the balance and writes nothing', async () => {
      givenLocks(lockedRow(1, '5.00'));

      const failure = await failureOf(() =>
        wallet.withdraw({ accountId: 1, amount: '7' }),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toBe(
        'Insufficient funds: available 5.00, requested 7.00',
      );
      expect(prisma.account.update).not.toHaveBeenCalled();
      expect(prisma.transaction.create).not.toHaveBeenCalled();
    });

    it('lets a withdrawal take the whole balance, to the cent', async () => {
      givenLocks(lockedRow(1, '0.30'));
      givenUpdates(accountRow(1, '0.00'));

      await wallet.withdraw({ accountId: 1, amount: '0.30' });

      expect(prisma.account.update).toHaveBeenCalledTimes(1);
    });

    it('checks against the available amount, so the money of open holds is off limits', async () => {
      givenLocks(lockedRow(1, '100.00'));
      givenHolds('30');

      const failure = await failureOf(() =>
        wallet.withdraw({ accountId: 1, amount: '80' }),
      );

      expect(failure.message).toBe(
        'Insufficient funds: available 70.00, requested 80.00',
      );
      expect(prisma.transaction.aggregate).toHaveBeenCalledWith({
        where: {
          accountFromId: 1,
          status: TransactionStatus.HELD,
          children: { none: {} },
        },
        _sum: { amount: true },
      });
    });
  });

  describe('transfer', () => {
    it('locks both accounts in ascending id order, whichever way round they are given', async () => {
      givenLocks(lockedRow(9, '100.00'), lockedRow(2, '0.00'));
      givenUpdates(accountRow(9, '60.00'), accountRow(2, '40.00'));

      await wallet.transfer({ fromAccountId: 9, toAccountId: 2, amount: '40' });

      expect(prisma.$queryRaw.mock.calls.map((call) => call[1])).toEqual([
        2, 9,
      ]);
    });

    it('moves the money in a single transaction: one decrement, one increment, one ledger entry', async () => {
      givenLocks(lockedRow(1, '100.00'), lockedRow(2, '0.00'));
      givenUpdates(accountRow(1, '60.00'), accountRow(2, '40.00'));

      const result = await wallet.transfer({
        fromAccountId: 1,
        toAccountId: 2,
        amount: '40',
        idempotencyKey: 'key-1',
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.account.update).toHaveBeenNthCalledWith(1, {
        where: { id: 1 },
        data: { balance: { decrement: dec('40') } },
      });
      expect(prisma.account.update).toHaveBeenNthCalledWith(2, {
        where: { id: 2 },
        data: { balance: { increment: dec('40') } },
      });
      expect(prisma.transaction.create).toHaveBeenCalledWith({
        data: {
          idempotencyKey: 'key-1',
          accountFromId: 1,
          accountToId: 2,
          amount: dec('40'),
          status: TransactionStatus.COMPLETED,
          createdAt: NOW,
        },
      });
      expect(result.fromAccount.balance.toFixed(2)).toBe('60.00');
      expect(result.toAccount.balance.toFixed(2)).toBe('40.00');
    });

    it('rejects accounts with different currencies and writes nothing', async () => {
      givenLocks(lockedRow(1, '100.00', 'USD'), lockedRow(2, '0.00', 'EUR'));

      const failure = await failureOf(() =>
        wallet.transfer({ fromAccountId: 1, toAccountId: 2, amount: '40' }),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toBe(
        'Currency mismatch: account 1 is USD, account 2 is EUR',
      );
      expect(prisma.account.update).not.toHaveBeenCalled();
      expect(prisma.transaction.create).not.toHaveBeenCalled();
    });

    it('rejects a transfer above the source balance and moves nothing', async () => {
      givenLocks(lockedRow(1, '10.00'), lockedRow(2, '0.00'));

      const failure = await failureOf(() =>
        wallet.transfer({ fromAccountId: 1, toAccountId: 2, amount: '40' }),
      );

      expect(failure.message).toBe(
        'Insufficient funds: available 10.00, requested 40.00',
      );
      expect(prisma.account.update).not.toHaveBeenCalled();
    });

    it('rejects a transfer to the same account before touching the database', async () => {
      const failure = await failureOf(() =>
        wallet.transfer({ fromAccountId: 1, toAccountId: 1, amount: '40' }),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toBe(
        'Source and destination accounts must differ',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('idempotency', () => {
    it('answers a repeated key with the stored transaction and writes nothing', async () => {
      givenLocks(lockedRow(1, '5.00'));
      prisma.transaction.findUnique.mockResolvedValue(stored);

      const result = await wallet.withdraw({
        accountId: 1,
        amount: '5',
        idempotencyKey: 'key-1',
      });

      expect(prisma.transaction.findUnique).toHaveBeenCalledWith({
        where: { idempotencyKey: 'key-1' },
      });
      expect(result.transaction).toBe(stored);
      expect(prisma.transaction.aggregate).not.toHaveBeenCalled();
      expect(prisma.account.update).not.toHaveBeenCalled();
      expect(prisma.transaction.create).not.toHaveBeenCalled();
    });

    it('does not look a key up when there is none', async () => {
      givenLocks(lockedRow(1, '1.00'));
      givenUpdates(accountRow(1, '2.00'));

      await wallet.deposit({ accountId: 1, amount: '1' });

      expect(prisma.transaction.findUnique).not.toHaveBeenCalled();
    });

    it('answers with the winner when a request with the same key got there first', async () => {
      givenLocks(lockedRow(1, '0.00'));
      givenUpdates(accountRow(1, '5.00'));
      prisma.transaction.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Unique constraint failed on the fields: (`idempotency_key`)',
          {
            code: 'P2002',
            clientVersion: '7.10.1',
          },
        ),
      );
      prisma.transaction.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(stored);
      prisma.account.findMany.mockResolvedValue([accountRow(1, '5.00')]);

      const result = await wallet.deposit({
        accountId: 1,
        amount: '5',
        idempotencyKey: 'key-1',
      });

      expect(result.transaction).toBe(stored);
      expect(result.account.balance.toFixed(2)).toBe('5.00');
      expect(prisma.account.findMany).toHaveBeenCalledWith({
        where: { id: { in: [1] } },
      });
    });
  });

  describe('errors', () => {
    it('answers 404 when an account does not exist and writes nothing', async () => {
      givenLocks(1, lockedRow(2, '0.00'));

      const failure = await failureOf(() =>
        wallet.transfer({ fromAccountId: 1, toAccountId: 2, amount: '1' }),
      );

      expect(failure).toBeInstanceOf(NotFoundException);
      expect(failure.message).toBe('Account 1 not found');
      expect(prisma.account.update).not.toHaveBeenCalled();
    });

    it('reports a rejected CHECK constraint as insufficient funds', async () => {
      givenLocks(lockedRow(1, '100.00'));
      prisma.account.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Invalid `prisma.account.update()` invocation: violates check constraint "accounts_balance_non_negative"',
          { code: 'P2039', clientVersion: '7.10.1' },
        ),
      );

      const failure = await failureOf(() =>
        wallet.withdraw({ accountId: 1, amount: '40' }),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toBe('Insufficient funds');
      expect(prisma.transaction.create).not.toHaveBeenCalled();
    });

    it('passes any other database error on', async () => {
      givenLocks(lockedRow(1, '100.00'));
      prisma.account.update.mockRejectedValue(new Error('connection lost'));

      await expect(
        wallet.withdraw({ accountId: 1, amount: '1' }),
      ).rejects.toThrow('connection lost');
    });
  });
});
