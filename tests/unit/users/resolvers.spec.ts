import { describe, expect, it, jest } from '@jest/globals';
import { Prisma } from '../../../src/generated/prisma/client.js';
import type {
  Account,
  Transaction,
} from '../../../src/generated/prisma/client.js';
import { UserService } from '../../../src/users/user.service.js';
import { UsersResolver } from '../../../src/users/users.resolver.js';
import { AccountsResolver } from '../../../src/users/accounts.resolver.js';
import type { RequestLoaders } from '../../../src/users/loaders.js';

const dec = (text: string) => new Prisma.Decimal(text);
const at = new Date('2026-06-15T12:00:00Z');

function account(overrides: Partial<Account> = {}): Account {
  return {
    id: 101,
    userId: 1,
    currency: 'USD',
    balance: dec('100'),
    ...overrides,
  };
}

/** Loaders where only the transactions loader answers, through the given mock. */
function loaders(
  load: jest.Mock<RequestLoaders['transactionsByAccount']['load']>,
): RequestLoaders {
  return { transactionsByAccount: { load } } as unknown as RequestLoaders;
}

type Entry = Transaction & { children: Transaction[] };

function transaction(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 1,
    idempotencyKey: null,
    accountFromId: null,
    accountToId: 101,
    amount: dec('40'),
    status: 'COMPLETED' as const,
    parentId: null,
    createdAt: at,
    children: [],
    ...overrides,
  };
}

describe('UsersResolver', () => {
  it('loads the accounts of a user through the batch loader', async () => {
    const load = jest
      .fn<RequestLoaders['accountsByUser']['load']>()
      .mockResolvedValue([account()]);
    const resolver = new UsersResolver({} as UserService);

    await expect(
      resolver.accounts({ id: 1, name: 'Alice' }, {
        accountsByUser: { load },
      } as unknown as RequestLoaders),
    ).resolves.toEqual([account()]);
    expect(load).toHaveBeenCalledWith(1);
  });

  it('queries the service', async () => {
    const service = {
      getUser: jest.fn<UserService['getUser']>().mockResolvedValue(null),
      getUsers: jest.fn<UserService['getUsers']>(),
    };
    const resolver = new UsersResolver(service as unknown as UserService);

    await resolver.user('Nobody');

    expect(service.getUser).toHaveBeenCalledWith('Nobody');
  });
});

describe('AccountsResolver', () => {
  function given(...transactions: ReturnType<typeof transaction>[]) {
    const load = jest
      .fn<RequestLoaders['transactionsByAccount']['load']>()
      .mockResolvedValue(transactions);
    return { resolver: new AccountsResolver(), load, loaders: loaders(load) };
  }

  it('derives the available amount from the stored balance and the open holds', async () => {
    const { resolver, loaders } = given(
      transaction({
        accountFromId: 101,
        accountToId: 801,
        amount: dec('30'),
        status: 'HELD',
      }),
    );

    const available = await resolver.available(
      account({ balance: dec('100') }),
      loaders,
    );

    expect(available.toFixed(2)).toBe('70.00');
  });

  it('lists the transactions newest first', async () => {
    const older = transaction({
      id: 1,
      createdAt: new Date('2026-06-01T00:00:00Z'),
    });
    const newer = transaction({ id: 2 });
    const { resolver, load, loaders } = given(older, newer);

    const listed = await resolver.transactions(account(), loaders);

    expect(listed).toEqual([newer, older]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('computes the monthly stats of the account', async () => {
    const { resolver, loaders } = given(
      transaction({ amount: dec('40') }),
      transaction({
        id: 2,
        accountFromId: 101,
        accountToId: null,
        amount: dec('10'),
      }),
    );

    const stats = await resolver.monthlyStats(account(), loaders);

    expect(stats).toEqual([
      { month: '2026-06', income: dec('40'), expense: dec('10'), count: 2 },
    ]);
  });

  it('reads the transactions once for the three fields', async () => {
    const { resolver, load, loaders } = given();

    await Promise.all([
      resolver.available(account(), loaders),
      resolver.transactions(account(), loaders),
      resolver.monthlyStats(account(), loaders),
    ]);

    expect(load).toHaveBeenCalledTimes(3);
  });
});
