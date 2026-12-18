import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import {
  Injectable,
  type INestApplication,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Client } from 'pg';
import { Prisma, PrismaClient } from '../../src/generated/prisma/client.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import {
  PrismaService,
  prismaClientOptions,
} from '../../src/prisma/prisma.service.js';

/**
 * Scaffolding of the suites that talk to PostgreSQL: a real database with
 * the migrations applied, the application booted in-process through the
 * Nest testing module, GraphQL requests through supertest.
 */

const run = promisify(execFile);
const root = process.cwd();

/** Brings the test database to the latest migration, once per process. */
let migrating: Promise<void> | undefined;

export function migrateTestDatabase(): Promise<void> {
  migrating ??= (async () => {
    await ensureDatabase();
    await run('npx', ['prisma', 'migrate', 'deploy'], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: databaseUrl() },
    });
  })().catch((error: Error) => {
    migrating = undefined;
    throw new Error(
      `Could not migrate the test database. Is PostgreSQL reachable at ${databaseUrl()}?\n${error.message}`,
    );
  });
  return migrating;
}

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

/** Creates the test database when it does not exist yet, as on a fresh `docker compose up db`. */
async function ensureDatabase(): Promise<void> {
  const url = new URL(databaseUrl());
  const name = url.pathname.slice(1);
  url.pathname = '/postgres';
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rows } = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [name],
    );
    if (rows.length === 0) await client.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    // Creating needs a role that may create databases; migrating then reports the real problem.
    console.warn(
      `Could not make sure the database ${name} exists: ${(error as Error).message}`,
    );
  } finally {
    await client.end();
  }
}

/** The app's PrismaService, but reporting every SQL statement it sends. */
@Injectable()
class QueryLoggingPrismaService
  extends PrismaClient
  implements OnModuleDestroy
{
  constructor() {
    super(prismaClientOptions([{ emit: 'event', level: 'query' }]));
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

export interface GraphQLErrorShape {
  message: string;
  path?: ReadonlyArray<string | number>;
  extensions?: { code?: string; status?: number };
}

export interface GraphQLResponse {
  data?: Record<string, unknown> | null;
  errors?: GraphQLErrorShape[];
}

export type GraphQL = (
  query: string,
  variables?: Record<string, unknown>,
) => Promise<GraphQLResponse>;

export interface StartedApp {
  /** Sends a GraphQL document to the app; resolves even when the answer has errors. */
  graphql: GraphQL;
  prisma: PrismaService;
  /** The SQL statements sent since the counter was last read. */
  readStatements: () => string[];
  /** A plain GET on the app's REST endpoints. */
  get: (path: string) => Promise<{ status: number; body: unknown }>;
  /** Where the app listens when started with `listen`; absent otherwise. */
  url?: string;
  stop: () => Promise<void>;
}

export interface StartOptions {
  /** Listen on a free port, for tools that speak HTTP over a socket. */
  listen?: boolean;
}

/**
 * Boots the application in-process, the way `main.ts` configures it, without
 * listening on a port: supertest talks to its HTTP server directly.
 */
export async function startApp(
  options: StartOptions = {},
): Promise<StartedApp> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useClass(QueryLoggingPrismaService)
    .compile();
  const app: INestApplication = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  if (options.listen) await app.listen(0, '127.0.0.1');

  const prisma = moduleRef.get<PrismaService>(PrismaService, { strict: false });
  const statements: string[] = [];
  const logging = prisma as unknown as {
    $on: (event: 'query', callback: (event: Prisma.QueryEvent) => void) => void;
  };
  logging.$on('query', (event) => statements.push(event.query));

  const server = app.getHttpServer();
  return {
    graphql: async (query, variables) => {
      const response = await request(server)
        .post('/graphql')
        .send({ query, variables });
      return response.body as GraphQLResponse;
    },
    prisma,
    readStatements: () => statements.splice(0),
    get: async (path) => {
      const response = await request(server).get(path);
      return { status: response.status, body: response.body as unknown };
    },
    url: options.listen ? await app.getUrl() : undefined,
    stop: () => app.close(),
  };
}

export interface Wallet {
  name: string;
  userId: number;
  /** In the order the currencies were given. */
  accounts: number[];
}

/** A user with one fresh account per currency, created straight in the database. */
export async function createWallet(
  prisma: PrismaService,
  prefix: string,
  currencies: string[],
): Promise<Wallet> {
  const user = await prisma.user.create({
    data: {
      name: `${prefix}${randomUUID()}`,
      accounts: { create: currencies.map((currency) => ({ currency })) },
    },
    include: { accounts: { orderBy: { id: 'asc' } } },
  });
  return {
    name: user.name,
    userId: user.id,
    accounts: user.accounts.map((account) => account.id),
  };
}

/** Deletes the wallet's transactions, accounts and the user. */
export async function removeWallet(
  prisma: PrismaService,
  wallet: Wallet,
): Promise<void> {
  const accounts = wallet.accounts;
  await prisma.transaction.deleteMany({
    where: {
      OR: [
        { accountFromId: { in: accounts } },
        { accountToId: { in: accounts } },
      ],
    },
  });
  await prisma.account.deleteMany({ where: { userId: wallet.userId } });
  await prisma.user.delete({ where: { id: wallet.userId } });
}

/** Deletes every wallet whose name starts with the prefix: what a crashed run left behind. */
export async function removeWallets(
  prisma: PrismaService,
  prefix: string,
): Promise<void> {
  const users = await prisma.user.findMany({
    where: { name: { startsWith: prefix } },
    include: { accounts: true },
  });
  for (const user of users) {
    await removeWallet(prisma, {
      name: user.name,
      userId: user.id,
      accounts: user.accounts.map((a) => a.id),
    });
  }
}

/** Deposits money through the API, so that the ledger and the balance agree. */
export async function fund(
  graphql: GraphQL,
  accountId: number,
  amount: string,
  idempotencyKey = randomUUID(),
): Promise<void> {
  const answer = await graphql(
    `
      mutation ($input: DepositInput!) {
        deposit(input: $input) {
          transaction {
            id
          }
        }
      }
    `,
    { input: { accountId, amount, idempotencyKey } },
  );
  if (answer.errors)
    throw new Error(
      `Could not fund account ${accountId}: ${answer.errors[0].message}`,
    );
}

/** The stored balance of an account, as text with two decimals. */
export async function storedBalance(
  prisma: PrismaService,
  accountId: number,
): Promise<string> {
  const account = await prisma.account.findUniqueOrThrow({
    where: { id: accountId },
  });
  return account.balance.toFixed(2);
}

/** Sum of the completed transactions of the accounts, by plain SQL: the ledger's own view of the balances. */
export async function ledgerBalances(
  prisma: PrismaService,
  accountIds: readonly number[],
): Promise<Map<number, string>> {
  const ids = Prisma.join(accountIds);
  const rows: Array<{ id: number; balance: string }> = await prisma.$queryRaw`
    SELECT "a"."id", COALESCE(SUM(
      CASE
        WHEN "t"."status" = 'COMPLETED' AND "t"."account_to" = "a"."id" THEN "t"."amount"
        WHEN "t"."status" = 'COMPLETED' AND "t"."account_from" = "a"."id" THEN -"t"."amount"
        ELSE 0
      END), 0)::numeric(18, 2)::text AS "balance"
    FROM "accounts" "a"
    LEFT JOIN "transactions" "t" ON "t"."account_to" = "a"."id" OR "t"."account_from" = "a"."id"
    WHERE "a"."id" IN (${ids})
    GROUP BY "a"."id"
  `;
  return new Map(rows.map((row) => [row.id, row.balance]));
}

/** Withdraws through the API with a unique key; the answer, whether or not it succeeded. */
export function withdraw(
  graphql: GraphQL,
  accountId: number,
  amount: string,
): Promise<GraphQLResponse> {
  return graphql(
    `
      mutation ($input: WithdrawInput!) {
        withdraw(input: $input) {
          transaction {
            id
          }
          account {
            balance
          }
        }
      }
    `,
    { input: { accountId, amount, idempotencyKey: randomUUID() } },
  );
}
