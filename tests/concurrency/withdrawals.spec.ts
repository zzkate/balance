import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  createWallet,
  fund,
  ledgerBalances,
  migrateTestDatabase,
  removeWallet,
  removeWallets,
  startApp,
  storedBalance,
  withdraw,
  type GraphQL,
  type GraphQLResponse,
  type StartedApp,
  type Wallet,
} from '../setup/app.js';

const PREFIX = 'concurrency-';

const countAccepted = (answers: GraphQLResponse[]) =>
  answers.filter((answer) => !answer.errors?.length).length;

describe('Concurrent withdrawals of one account', () => {
  let replicaA: StartedApp;
  let replicaB: StartedApp;
  let wallet: Wallet;

  beforeAll(async () => {
    await migrateTestDatabase();
    // Two applications on one database: each has its own connections, as two
    // replicas behind the load balancer would.
    replicaA = await startApp();
    replicaB = await startApp();
    await removeWallets(replicaA.prisma, PREFIX);
  });

  beforeEach(async () => {
    wallet = await createWallet(replicaA.prisma, PREFIX, ['USD', 'USD']);
  });

  afterEach(async () => {
    await removeWallet(replicaA.prisma, wallet);
  });

  afterAll(async () => {
    await replicaA.stop();
    await replicaB.stop();
  });

  /** Fires `count` withdrawals of `amount` at once and checks what is left. */
  async function expectLimitedToBalance(
    count: number,
    amount: string,
    roundRobin: boolean,
  ) {
    const [account] = wallet.accounts;
    await fund(replicaA.graphql, account, '1000.00');

    const answers = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        (roundRobin && index % 2 === 1 ? replicaB.graphql : replicaA.graphql)(
          `mutation ($input: WithdrawInput!) {
            withdraw(input: $input) { transaction { id } account { balance } }
          }`,
          {
            input: { accountId: account, amount, idempotencyKey: randomUUID() },
          },
        ),
      ),
    );

    const accepted = countAccepted(answers);
    const rejected = answers.filter((answer) => answer.errors?.length);
    // As many as the balance allows, and no more.
    const expected = Math.min(count, Math.floor(1000 / Number(amount)));
    const left = (1000 - expected * Number(amount)).toFixed(2);

    expect(accepted).toBe(expected);
    expect(rejected).toHaveLength(count - expected);
    for (const answer of rejected) {
      expect(answer.errors?.[0]).toMatchObject({
        extensions: { code: 'BAD_REQUEST' },
      });
      expect(answer.errors?.[0].message).toContain('Insufficient funds');
    }

    // The balance is what the accepted withdrawals left, never below zero.
    expect(await storedBalance(replicaA.prisma, account)).toBe(left);
    expect(await ledgerBalances(replicaA.prisma, [account])).toEqual(
      new Map([[account, left]]),
    );

    // One ledger row per accepted withdrawal, each with its own id.
    const rows = await replicaA.prisma.transaction.findMany({
      where: { accountFromId: account },
    });
    expect(rows).toHaveLength(expected);
    expect(new Set(rows.map((row) => row.id)).size).toBe(expected);
  }

  it('50 through one application: no more than the balance allows, none below zero', async () => {
    await expectLimitedToBalance(50, '30.00', false);
  });

  it('50 split over two applications sharing the database: the same', async () => {
    await expectLimitedToBalance(50, '30.00', true);
  });

  it('100 that exactly empty the account: every one goes through and the balance is 0.00', async () => {
    await expectLimitedToBalance(100, '10.00', true);
  });

  it('100 transfers in both directions between two accounts all go through', async () => {
    const [first, second] = wallet.accounts;
    await fund(replicaA.graphql, first, '60.00');
    await fund(replicaA.graphql, second, '40.00');
    const transfer = (
      gql: GraphQL,
      fromAccountId: number,
      toAccountId: number,
    ) =>
      gql(
        `mutation ($input: TransferInput!) { transfer(input: $input) { transaction { id } } }`,
        {
          input: {
            fromAccountId,
            toAccountId,
            amount: '0.10',
            idempotencyKey: randomUUID(),
          },
        },
      );

    // Two opposite transfers of the same pair lock the same two rows: without
    // a single lock order they would deadlock and some would fail.
    const answers = await Promise.all([
      ...Array.from({ length: 50 }, (_, index) =>
        transfer(
          index % 2 === 0 ? replicaA.graphql : replicaB.graphql,
          first,
          second,
        ),
      ),
      ...Array.from({ length: 50 }, (_, index) =>
        transfer(
          index % 2 === 1 ? replicaA.graphql : replicaB.graphql,
          second,
          first,
        ),
      ),
    ]);

    expect(answers.filter((answer) => answer.errors?.length)).toEqual([]);
    const [firstBalance, secondBalance] = await Promise.all([
      storedBalance(replicaA.prisma, first),
      storedBalance(replicaB.prisma, second),
    ]);
    // 60.00 and 40.00 change hands in 50 transfers of 0.10 each way: net zero.
    expect([firstBalance, secondBalance]).toEqual(['60.00', '40.00']);
  });

  it('one idempotency key sent 20 times at once creates a single transaction', async () => {
    const [account] = wallet.accounts;
    const key = randomUUID();

    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? replicaA.graphql : replicaB.graphql)(
          'mutation ($key: String!) { deposit(input: { accountId: ' +
            `${account}, amount: "5.00", idempotencyKey: $key }) { transaction { id } } }`,
          { key },
        ),
      ),
    );

    expect(answers.filter((answer) => answer.errors?.length)).toEqual([]);
    const ids = new Set(
      answers.map(
        (answer) =>
          (answer.data?.deposit as { transaction: { id: number } }).transaction
            .id,
      ),
    );
    expect(ids.size).toBe(1);
    expect(await storedBalance(replicaA.prisma, account)).toBe('5.00');
    expect(
      await replicaA.prisma.transaction.count({
        where: { accountToId: account },
      }),
    ).toBe(1);
  });
});
