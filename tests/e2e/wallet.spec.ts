import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { failureOf } from '../helpers.js';
import {
  createWallet,
  ledgerBalances,
  migrateTestDatabase,
  removeWallet,
  removeWallets,
  startApp,
  type GraphQL,
  type GraphQLResponse,
  type StartedApp,
  type Wallet,
} from '../setup/app.js';

const PREFIX = 'e2e-';

interface TransactionView {
  amount: string;
  status: string;
  accountFromId: number | null;
  accountToId: number | null;
}

interface AccountView {
  id: number;
  currency: string;
  balance: string;
  available: string;
  transactions: TransactionView[];
  monthlyStats: Array<{
    month: string;
    income: string;
    expense: string;
    count: number;
  }>;
}

interface UserView {
  name: string;
  accounts: AccountView[];
}

const MONTH = new Date().toISOString().slice(0, 7);
const cents = (text: string) => Math.round(Number(text) * 100);

describe('A day in the wallet, end to end', () => {
  let app: StartedApp;
  let gql: GraphQL;
  let alice: Wallet;
  let bob: Wallet;

  /** Sends a mutation and returns its data; fails the test on a GraphQL error. */
  async function mutate<T>(
    query: string,
    input: Record<string, unknown>,
  ): Promise<T> {
    const answer = await gql(query, { input });
    if (answer.errors?.length) {
      throw new Error(
        `Mutation failed: ${answer.errors.map((error) => error.message).join('; ')}`,
      );
    }
    return answer.data as T;
  }

  const deposit = (
    accountId: number,
    amount: string,
    idempotencyKey?: string,
  ) =>
    mutate<{ deposit: { account: { balance: string } } }>(
      'mutation ($input: DepositInput!) { deposit(input: $input) { account { balance } } }',
      { accountId, amount, idempotencyKey },
    ).then((data) => data.deposit.account.balance);

  const transfer = (
    fromAccountId: number,
    toAccountId: number,
    amount: string,
    idempotencyKey?: string,
  ) =>
    mutate<{ transfer: { transaction: { id: number } } }>(
      'mutation ($input: TransferInput!) { transfer(input: $input) { transaction { id } } }',
      { fromAccountId, toAccountId, amount, idempotencyKey },
    ).then((data) => data.transfer.transaction.id);

  const withdraw = (accountId: number, amount: string) =>
    mutate<{ withdraw: { transaction: { id: number } } }>(
      'mutation ($input: WithdrawInput!) { withdraw(input: $input) { transaction { id } } }',
      { accountId, amount },
    );

  const readUser = async (name: string): Promise<UserView | null> => {
    const answer = await gql(
      `query User($name: String!) {
        user(name: $name) {
          name
          accounts {
            id
            currency
            balance
            available
            transactions { amount status accountFromId accountToId }
            monthlyStats { month income expense count }
          }
        }
      }`,
      { name },
    );
    if (answer.errors?.length)
      throw new Error(answer.errors.map((error) => error.message).join('; '));
    return (answer.data?.user as UserView | null | undefined) ?? null;
  };

  const accountsOf = (view: UserView): Map<number, AccountView> =>
    new Map(view.accounts.map((account) => [account.id, account] as const));

  beforeAll(async () => {
    await migrateTestDatabase();
    app = await startApp();
    gql = app.graphql;
    await removeWallets(app.prisma, PREFIX);
  });

  beforeEach(async () => {
    // Alice has two USD accounts and one in EUR; Bob has a USD account.
    alice = await createWallet(app.prisma, PREFIX, ['USD', 'USD', 'EUR']);
    bob = await createWallet(app.prisma, PREFIX, ['USD']);
  });

  afterEach(async () => {
    await removeWallet(app.prisma, alice);
    await removeWallet(app.prisma, bob);
  });

  afterAll(async () => {
    await app.stop();
  });

  it('deposit, transfer, withdraw: the user query adds up to the last cent', async () => {
    const [salary, savings, euro] = alice.accounts;
    const [bobUsd] = bob.accounts;

    // Salaries and a deposit arrive.
    expect(await deposit(salary, '1000.00', 'salary')).toBe('1000.00');
    expect(await deposit(savings, '250.50')).toBe('250.50');
    expect(await deposit(bobUsd, '500.00')).toBe('500.00');

    // Alice puts money aside and pays Bob.
    await transfer(salary, savings, '300.25');
    const payment = await transfer(salary, bobUsd, '100.00', 'payment-to-bob');
    await withdraw(savings, '50.50');

    // The wallet refuses what it must.
    const otherCurrency = await failureOf(() =>
      transfer(euro, bobUsd, '10.00'),
    );
    expect(otherCurrency.message).toContain('Currency mismatch');
    const tooMuch = await failureOf(() => withdraw(salary, '700.00'));
    expect(tooMuch.message).toContain('Insufficient funds');

    // The client retries the payment because the answer got lost: same key, same transaction.
    const retry = await transfer(salary, bobUsd, '100.00', 'payment-to-bob');

    expect(retry).toBe(payment);

    const aliceAccounts = accountsOf((await readUser(alice.name)) as UserView);
    const bobAccounts = accountsOf((await readUser(bob.name)) as UserView);

    // Salary account: 1000.00 in, 300.25 and 100.00 out; transactions newest first.
    expect(aliceAccounts.get(salary)).toMatchObject({
      currency: 'USD',
      balance: '599.75',
      available: '599.75',
    });
    expect(
      aliceAccounts
        .get(salary)
        ?.transactions.map((transaction) => transaction.amount),
    ).toEqual(['100.00', '300.25', '1000.00']);
    expect(aliceAccounts.get(salary)?.monthlyStats).toEqual([
      { month: MONTH, income: '1000.00', expense: '400.25', count: 3 },
    ]);

    // Savings: 250.50 and 300.25 in, 50.50 out.
    expect(aliceAccounts.get(savings)).toMatchObject({
      balance: '500.25',
      available: '500.25',
    });
    expect(
      aliceAccounts
        .get(savings)
        ?.transactions.map((transaction) => transaction.amount),
    ).toEqual(['50.50', '300.25', '250.50']);
    expect(aliceAccounts.get(savings)?.monthlyStats).toEqual([
      { month: MONTH, income: '250.50', expense: '50.50', count: 3 },
    ]);

    // The euro account was never used.
    expect(aliceAccounts.get(euro)).toMatchObject({
      currency: 'EUR',
      balance: '0.00',
      available: '0.00',
    });
    expect(aliceAccounts.get(euro)?.transactions).toEqual([]);
    expect(aliceAccounts.get(euro)?.monthlyStats).toEqual([]);

    // Bob: his own 500.00 and Alice's 100.00, once.
    expect(bobAccounts.get(bobUsd)).toMatchObject({
      balance: '600.00',
      available: '600.00',
    });
    expect(
      bobAccounts
        .get(bobUsd)
        ?.transactions.map((transaction) => transaction.amount),
    ).toEqual(['100.00', '500.00']);
    expect(bobAccounts.get(bobUsd)?.monthlyStats).toEqual([
      { month: MONTH, income: '500.00', expense: '0.00', count: 2 },
    ]);

    // Money is conserved: what went in minus what came out is what is left.
    const paidIn = cents('1000.00') + cents('250.50') + cents('500.00');
    const left = [...aliceAccounts.values(), ...bobAccounts.values()].reduce(
      (sum, account) => sum + cents(account.balance),
      0,
    );
    expect(left).toBe(paidIn - cents('50.50'));

    // Six ledger rows: three deposits, two transfers, one withdrawal. A transfer
    // is one row for both of its accounts. The stored balances are the ledger's.
    const accountIds = [...alice.accounts, ...bob.accounts];
    const rows = await app.prisma.transaction.count({
      where: {
        OR: [
          { accountFromId: { in: accountIds } },
          { accountToId: { in: accountIds } },
        ],
      },
    });
    expect(rows).toBe(6);
    for (const [id, balance] of await ledgerBalances(app.prisma, accountIds)) {
      const view = aliceAccounts.get(id) ?? bobAccounts.get(id);
      expect([id, balance]).toEqual([id, view?.balance]);
    }
  });

  it('lists the users with their accounts', async () => {
    await deposit(alice.accounts[0], '5.00');
    await deposit(bob.accounts[0], '7.00');

    const answer = await gql('{ users { name accounts { id balance } } }');
    const users = answer.data?.users as Array<{
      name: string;
      accounts: Array<{ id: number; balance: string }>;
    }>;

    expect(
      users
        .find((user) => user.name === alice.name)
        ?.accounts.map((account) => account.balance),
    ).toEqual(['5.00', '0.00', '0.00']);
    expect(
      users
        .find((user) => user.name === bob.name)
        ?.accounts.map((account) => account.balance),
    ).toEqual(['7.00']);
  });

  it('answers null for an unknown user and a clean error for a refused operation', async () => {
    expect(await readUser('nobody')).toBeNull();

    const refused: GraphQLResponse = await gql(
      'mutation ($input: WithdrawInput!) { withdraw(input: $input) { transaction { id } } }',
      { input: { accountId: alice.accounts[0], amount: '1.00' } },
    );

    expect(refused.data).toBeNull();
    expect(refused.errors?.[0]).toMatchObject({
      message: 'Insufficient funds: available 0.00, requested 1.00',
      extensions: { code: 'BAD_REQUEST' },
    });
  });
});
