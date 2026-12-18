import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { failureOf } from '../helpers.js';
import {
  createWallet,
  fund,
  ledgerBalances,
  migrateTestDatabase,
  removeWallet,
  removeWallets,
  startApp,
  storedBalance,
  type GraphQL,
  type GraphQLErrorShape,
  type GraphQLResponse,
  type StartedApp,
  type Wallet,
} from '../setup/app.js';

const PREFIX = 'integration-';

interface TransactionView {
  id: number;
  amount: string;
  status: string;
  accountToId: number | null;
  accountFromId: number | null;
  idempotencyKey: string | null;
}

interface AccountView {
  id: number;
  balance: string;
  available: string;
}

interface DepositData {
  deposit: { transaction: TransactionView; account: AccountView };
}

interface WithdrawData {
  withdraw: { transaction: TransactionView; account: AccountView };
}

interface TransferData {
  transfer: {
    transaction: TransactionView;
    fromAccount: AccountView;
    toAccount: AccountView;
  };
}

interface MonthlyStat {
  month: string;
  income: string;
  expense: string;
  count: number;
}

/** The data of a successful answer; fails the test when the API answered with errors. */
function dataOf<T>(answer: GraphQLResponse): T {
  if (answer.errors?.length) {
    throw new Error(
      `GraphQL answered with errors: ${answer.errors.map((error) => error.message).join('; ')}`,
    );
  }
  return answer.data as T;
}

/** The first error of a failed answer; fails the test when the API answered with data. */
function errorOf(answer: GraphQLResponse): GraphQLErrorShape {
  const error = answer.errors?.[0];
  if (!error)
    throw new Error(
      `Expected a GraphQL error, got ${JSON.stringify(answer.data)}`,
    );
  expect(answer.data ?? null).toBeNull();
  return error;
}

/** The tables one SQL statement reads from. */
function tablesOf(statement: string): string {
  return [...statement.matchAll(/FROM (?:"public"\.)?"([a-z_]+)"/g)]
    .map((match) => match[1])
    .join('+');
}

describe('GraphQL API on PostgreSQL', () => {
  let app: StartedApp;
  let prisma: PrismaService;
  let gql: GraphQL;
  let wallet: Wallet;

  const deposit = async (
    accountId: number,
    amount: string,
    idempotencyKey?: string,
  ) =>
    dataOf<DepositData>(
      await gql(
        `mutation ($input: DepositInput!) {
          deposit(input: $input) {
            transaction { id amount status accountToId accountFromId idempotencyKey }
            account { id balance }
          }
        }`,
        { input: { accountId, amount, idempotencyKey } },
      ),
    ).deposit;

  const withdraw = (
    accountId: number,
    amount: string,
    idempotencyKey?: string,
  ) =>
    gql(
      `mutation ($input: WithdrawInput!) {
        withdraw(input: $input) { transaction { id amount accountToId accountFromId } account { balance } }
      }`,
      { input: { accountId, amount, idempotencyKey } },
    );

  const transfer = (
    fromAccountId: number,
    toAccountId: number,
    amount: string,
    idempotencyKey?: string,
  ) =>
    gql(
      `mutation ($input: TransferInput!) {
        transfer(input: $input) {
          transaction { id amount accountFromId accountToId }
          fromAccount { balance }
          toAccount { balance }
        }
      }`,
      { input: { fromAccountId, toAccountId, amount, idempotencyKey } },
    );

  /** Every ledger row of the wallet. */
  const ledger = () =>
    prisma.transaction.findMany({
      where: {
        OR: [
          { accountFromId: { in: wallet.accounts } },
          { accountToId: { in: wallet.accounts } },
        ],
      },
      orderBy: { id: 'asc' },
    });

  /** The SQL statements one request costs. */
  const statementsFor = async (query: string) => {
    app.readStatements();
    dataOf(await gql(query));
    return app.readStatements();
  };

  beforeAll(async () => {
    await migrateTestDatabase();
    app = await startApp();
    prisma = app.prisma;
    gql = app.graphql;
    await removeWallets(prisma, PREFIX);
  });

  beforeEach(async () => {
    wallet = await createWallet(prisma, PREFIX, ['USD', 'USD', 'EUR']);
  });

  afterEach(async () => {
    await removeWallet(prisma, wallet);
  });

  afterAll(async () => {
    await app.stop();
  });

  it('answers the health check and the ping query', async () => {
    await expect(app.get('/api/health')).resolves.toMatchObject({
      status: 200,
      body: { status: 'ok' },
    });
    await expect(gql('{ ping }')).resolves.toEqual({ data: { ping: 'pong' } });
  });

  it('exposes money as the Decimal scalar', async () => {
    type TypeNode = {
      kind: string;
      name: string | null;
      ofType: TypeNode | null;
    };
    const { __type } = dataOf<{
      __type: { fields: Array<{ name: string; type: TypeNode }> };
    }>(
      await gql(
        '{ __type(name: "Account") { fields { name type { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } }',
      ),
    );
    // The wrappers around the named type, outermost first: "NON_NULL>LIST>NON_NULL>Transaction".
    const shapeOf = (field: string): string => {
      const parts: string[] = [];
      for (
        let node: TypeNode | null | undefined = __type.fields.find(
          (candidate) => candidate.name === field,
        )?.type;
        node;
        node = node.ofType
      ) {
        parts.push(node.name ?? node.kind);
      }
      return parts.join('>');
    };

    expect(shapeOf('balance')).toBe('NON_NULL>Decimal');
    expect(shapeOf('available')).toBe('NON_NULL>Decimal');
    expect(shapeOf('transactions')).toBe('NON_NULL>LIST>NON_NULL>Transaction');
    expect(shapeOf('monthlyStats')).toBe('NON_NULL>LIST>NON_NULL>MonthlyStats');
  });

  it('deposit stores the amount and raises the stored balance', async () => {
    const result = await deposit(wallet.accounts[0], '10.50', 'key-deposit');

    expect(result.transaction).toMatchObject({
      amount: '10.50',
      status: 'COMPLETED',
      accountToId: wallet.accounts[0],
      accountFromId: null,
      idempotencyKey: 'key-deposit',
    });
    expect(result.account.balance).toBe('10.50');
    expect(await storedBalance(prisma, wallet.accounts[0])).toBe('10.50');
    expect((await ledger()).map((row) => row.amount.toFixed(2))).toEqual([
      '10.50',
    ]);
  });

  it('withdraw lowers the balance, and only within what is available', async () => {
    await fund(gql, wallet.accounts[0], '10.00');

    const { withdraw: result } = dataOf<WithdrawData>(
      await withdraw(wallet.accounts[0], '4'),
    );
    expect(result.account.balance).toBe('6.00');
    expect(result.transaction).toMatchObject({
      amount: '4.00',
      accountFromId: wallet.accounts[0],
      accountToId: null,
    });

    const error = errorOf(await withdraw(wallet.accounts[0], '7'));
    expect(error.extensions?.code).toBe('BAD_REQUEST');
    expect(error.message).toBe(
      'Insufficient funds: available 6.00, requested 7.00',
    );
    expect(await storedBalance(prisma, wallet.accounts[0])).toBe('6.00');
    expect(await ledger()).toHaveLength(2);
  });

  it('transfer moves the money in one ledger entry and keeps the total', async () => {
    await fund(gql, wallet.accounts[0], '100.00');

    const { transfer: result } = dataOf<TransferData>(
      await transfer(wallet.accounts[0], wallet.accounts[1], '40.25'),
    );

    expect(result.fromAccount.balance).toBe('59.75');
    expect(result.toAccount.balance).toBe('40.25');
    expect(result.transaction).toMatchObject({
      amount: '40.25',
      accountFromId: wallet.accounts[0],
      accountToId: wallet.accounts[1],
    });
    expect(await ledger()).toHaveLength(2);
    expect(
      await Promise.all(
        wallet.accounts.slice(0, 2).map((id) => storedBalance(prisma, id)),
      ),
    ).toEqual(['59.75', '40.25']);
  });

  it('refuses a transfer between accounts of different currencies and changes nothing', async () => {
    await fund(gql, wallet.accounts[0], '100.00');

    const error = errorOf(
      await transfer(wallet.accounts[0], wallet.accounts[2], '10'),
    );

    expect(error.extensions?.code).toBe('BAD_REQUEST');
    expect(error.message).toBe(
      `Currency mismatch: account ${wallet.accounts[0]} is USD, account ${wallet.accounts[2]} is EUR`,
    );
    expect(await storedBalance(prisma, wallet.accounts[0])).toBe('100.00');
    expect(await storedBalance(prisma, wallet.accounts[2])).toBe('0.00');
    expect(await ledger()).toHaveLength(1);
  });

  it('refuses a transfer to the same account', async () => {
    const error = errorOf(
      await transfer(wallet.accounts[0], wallet.accounts[0], '10'),
    );

    expect(error.extensions?.code).toBe('BAD_REQUEST');
    expect(error.message).toBe('Source and destination accounts must differ');
  });

  it('refuses a transfer above the source balance and moves nothing', async () => {
    await fund(gql, wallet.accounts[0], '10.00');

    const error = errorOf(
      await transfer(wallet.accounts[0], wallet.accounts[1], '40'),
    );

    expect(error.extensions?.code).toBe('BAD_REQUEST');
    expect(error.message).toBe(
      'Insufficient funds: available 10.00, requested 40.00',
    );
    expect(await storedBalance(prisma, wallet.accounts[1])).toBe('0.00');
  });

  it('answers NOT_FOUND for an unknown account', async () => {
    const [unknownTarget, unknownSource, unknownDestination] = [
      await gql(
        'mutation { deposit(input: { accountId: 999999, amount: "1" }) { transaction { id } } }',
      ),
      await gql(
        `mutation { transfer(input: { fromAccountId: 999999, toAccountId: ${wallet.accounts[0]}, amount: "1" }) { transaction { id } } }`,
      ),
      await gql(
        `mutation { transfer(input: { fromAccountId: ${wallet.accounts[0]}, toAccountId: 999999, amount: "1" }) { transaction { id } } }`,
      ),
    ];

    for (const answer of [unknownTarget, unknownSource, unknownDestination]) {
      const error = errorOf(answer);
      expect(error.extensions?.code).toBe('NOT_FOUND');
      expect(error.message).toBe('Account 999999 not found');
    }
    expect(await ledger()).toHaveLength(0);
  });

  it('answers a repeated idempotency key with the first transaction and changes nothing', async () => {
    const first = await deposit(wallet.accounts[0], '10.00', 'key-once');

    const again = await deposit(wallet.accounts[0], '10.00', 'key-once');
    const otherAmount = await deposit(wallet.accounts[0], '500.00', 'key-once');

    expect(again.transaction.id).toBe(first.transaction.id);
    expect(otherAmount.transaction.id).toBe(first.transaction.id);
    expect(otherAmount.transaction.amount).toBe('10.00');
    expect(await storedBalance(prisma, wallet.accounts[0])).toBe('10.00');
    expect(await ledger()).toHaveLength(1);
  });

  it('treats the key as the identity of the request across operations', async () => {
    const deposited = await deposit(wallet.accounts[0], '10.00', 'key-shared');

    const { withdraw: replay } = dataOf<WithdrawData>(
      await withdraw(wallet.accounts[0], '10.00', 'key-shared'),
    );

    expect(replay.transaction.id).toBe(deposited.transaction.id);
    expect(replay.transaction.accountFromId).toBeNull();
    expect(await storedBalance(prisma, wallet.accounts[0])).toBe('10.00');
  });

  it('writes a transaction without a key when none is given', async () => {
    await deposit(wallet.accounts[0], '1.00');

    expect((await ledger())[0]).toMatchObject({ idempotencyKey: null });
  });

  it.each(['0', '-1', '1.005', 'abc', '1000000000.01'])(
    'rejects the amount "%s"',
    async (amount) => {
      const error = errorOf(
        await gql(
          `mutation { deposit(input: { accountId: ${wallet.accounts[0]}, amount: "${amount}" }) { transaction { id } } }`,
        ),
      );

      expect(error.message).toContain('is not a money amount');
      expect(await ledger()).toHaveLength(0);
    },
  );

  it('rejects fields the input does not declare and invalid ids', async () => {
    const unknownField = errorOf(
      await gql(
        `mutation { deposit(input: { accountId: ${wallet.accounts[0]}, amount: "1", tip: "1" }) { transaction { id } } }`,
      ),
    );
    expect(unknownField.extensions?.code).toBe('GRAPHQL_VALIDATION_FAILED');

    const invalidId = errorOf(
      await gql(
        'mutation { deposit(input: { accountId: 0, amount: "1" }) { transaction { id } } }',
      ),
    );
    expect(invalidId.extensions?.code).toBe('BAD_REQUEST');
    expect(invalidId.message).toContain('accountId');
  });

  it('derives available from the stored balance and the open holds', async () => {
    type Data = { users: Array<{ accounts: Array<AccountView> }> };
    const { users } = dataOf<Data>(
      await gql('{ users { accounts { id balance available } } }'),
    );
    const accounts = new Map(
      users.flatMap((user) =>
        user.accounts.map((account) => [account.id, account] as const),
      ),
    );

    // From the reference data: account 101 has 300.00 in an open hold (#22);
    // holds that have a child (#4, #23, #25) no longer reserve anything, and
    // an incoming hold (#27) reserves nothing either.
    expect(accounts.get(101)).toMatchObject({
      balance: '5723.68',
      available: '5423.68',
    });
    expect(accounts.get(102)).toMatchObject({
      balance: '501.23',
      available: '301.23',
    });
    // Only settled holds here: everything is available.
    expect(accounts.get(301)).toMatchObject({
      balance: '1047.23',
      available: '1047.23',
    });
  });

  it('keeps every stored balance equal to its ledger', async () => {
    await fund(gql, wallet.accounts[0], '10.00');
    await fund(gql, wallet.accounts[1], '2.50');
    dataOf(await transfer(wallet.accounts[0], wallet.accounts[1], '1.25'));

    // The accounts of the reference data (ids up to 1001; other suites keep
    // creating and changing their own accounts in the same database) and this
    // test's own.
    const stored = await prisma.account.findMany({
      where: { id: { lte: 1001 } },
    });
    const expected = await ledgerBalances(
      prisma,
      stored.map((account) => account.id),
    );

    expect(stored.length).toBeGreaterThan(15);
    for (const account of stored) {
      expect([account.id, account.balance.toFixed(2)]).toEqual([
        account.id,
        expected.get(account.id),
      ]);
    }
  });

  it('lets the database itself refuse a negative balance', async () => {
    await fund(gql, wallet.accounts[0], '10.00');

    const failure = await failureOf(() =>
      prisma.account.update({
        where: { id: wallet.accounts[0] },
        data: { balance: { decrement: new Prisma.Decimal('999.00') } },
      }),
    );

    expect(failure).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(failure.message).toContain('accounts_balance_non_negative');
    expect(await storedBalance(prisma, wallet.accounts[0])).toBe('10.00');
  });

  it('computes monthly stats like a plain SQL aggregate does', async () => {
    type Data = {
      user: { accounts: Array<{ id: number; monthlyStats: MonthlyStat[] }> };
    };
    const { user } = dataOf<Data>(
      await gql(
        '{ user(name: "Alice") { accounts { id monthlyStats { month income expense count } } } }',
      ),
    );

    const rows: Array<{ id: number } & MonthlyStat> = await prisma.$queryRaw`
      SELECT "a"."id",
        to_char(date_trunc('month', "t"."created_at" AT TIME ZONE 'UTC'), 'YYYY-MM') AS "month",
        SUM(CASE WHEN "t"."account_to" = "a"."id" AND "t"."account_from" IS NULL THEN "t"."amount" ELSE 0 END)::numeric(18, 2)::text AS "income",
        SUM(CASE WHEN "t"."account_from" = "a"."id" THEN "t"."amount" ELSE 0 END)::numeric(18, 2)::text AS "expense",
        COUNT(*)::int AS "count"
      FROM "accounts" "a"
      JOIN "transactions" "t" ON "t"."account_to" = "a"."id" OR "t"."account_from" = "a"."id"
      WHERE "t"."status" = 'COMPLETED' AND "a"."id" IN (101, 102, 103)
      GROUP BY "a"."id", 2
      ORDER BY "a"."id", 2`;

    expect(rows.length).toBeGreaterThan(5);
    for (const account of user.accounts) {
      const expected = rows
        .filter((row) => row.id === account.id)
        .map(({ month, income, expense, count }) => ({
          month,
          income,
          expense,
          count,
        }));
      expect(account.monthlyStats).toEqual(expected);
    }
  });

  it('reads timestamps in UTC, whatever time zone the server is in', async () => {
    const [{ TimeZone }] = await prisma.$queryRaw<
      Array<{ TimeZone: string }>
    >`SHOW timezone`;
    expect(TimeZone).toBe('UTC');

    const boundary = new Date('2026-01-31T23:59:59.999Z');
    const created = await prisma.transaction.create({
      data: {
        accountToId: wallet.accounts[0],
        amount: new Prisma.Decimal('1'),
        status: 'COMPLETED',
        createdAt: boundary,
      },
    });
    const read = await prisma.transaction.findUniqueOrThrow({
      where: { id: created.id },
    });

    expect(created.createdAt.toISOString()).toBe('2026-01-31T23:59:59.999Z');
    expect(read.createdAt.toISOString()).toBe('2026-01-31T23:59:59.999Z');
  });

  it('documents the schema: every type and field of the API carries a description', async () => {
    // The explorer at /graphql shows these texts; a field without one shows up blank there.
    type FieldDoc = { name: string; description: string | null };
    type TypeDoc = {
      name: string;
      kind: string;
      description: string | null;
      fields: FieldDoc[] | null;
      inputFields: FieldDoc[] | null;
    };
    const schema = dataOf<{ __schema: { types: TypeDoc[] } }>(
      await gql(
        '{ __schema { types { name kind description fields { name description } inputFields { name description } } } }',
      ),
    );
    const own = schema.__schema.types.filter(
      (type) =>
        (type.kind === 'OBJECT' || type.kind === 'INPUT_OBJECT') &&
        // Not the types of introspection itself (__Schema, __Type, ...).
        !type.name.startsWith('__'),
    );
    // NestJS 14 builds the root types Query and Mutation without a place for
    // a description; their fields carry it.
    const withoutOwnDescription = new Set(['Query', 'Mutation']);
    const apiTypes = own.map((type) => type.name);

    expect(apiTypes).toEqual(
      expect.arrayContaining([
        'Query',
        'Mutation',
        'User',
        'Account',
        'Transaction',
        'MonthlyStats',
      ]),
    );
    for (const type of own) {
      if (!withoutOwnDescription.has(type.name)) {
        expect([type.name, type.description]).toEqual([
          type.name,
          expect.any(String),
        ]);
      }
      for (const field of [
        ...(type.fields ?? []),
        ...(type.inputFields ?? []),
      ]) {
        expect([type.name, field.name, field.description]).toEqual([
          type.name,
          field.name,
          expect.any(String),
        ]);
      }
    }
  });

  it('does not load transactions unless they are asked for', async () => {
    expect(
      (await statementsFor('{ users { name accounts { balance } } }')).map(
        tablesOf,
      ),
    ).toEqual(['users', 'accounts']);
  });

  it('loads a list of users with one query per list, however many rows there are', async () => {
    const query = '{ users { name accounts { balance transactions { id } } } }';
    const few = await statementsFor(query);

    const extra: Wallet[] = [];
    for (let index = 0; index < 5; index += 1)
      extra.push(await createWallet(prisma, PREFIX, ['USD', 'USD']));
    const more = await statementsFor(query);
    for (const created of extra) await removeWallet(prisma, created);

    // users, their accounts, the accounts' transactions and, in one batch, the children of those transactions
    expect(more.map(tablesOf)).toEqual([
      'users',
      'accounts',
      'transactions',
      'transactions',
    ]);
    expect(more).toHaveLength(few.length);
  });

  it('reads the transactions of an account once for all the fields that need them', async () => {
    const statements = await statementsFor(
      '{ user(name: "Alice") { accounts { available transactions { id } monthlyStats { month } } } }',
    );

    expect(statements.map(tablesOf)).toEqual([
      'users',
      'accounts',
      'transactions',
      'transactions',
    ]);
  });
});
