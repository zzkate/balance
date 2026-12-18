# Decisions

Why this project is built the way it is. Each entry states what was chosen
and answers the question that came with it: why this option, what the
alternatives were, and what would make it change.

## Money type

Chosen: `amount` and `Account.balance` are `DECIMAL(18, 2)`; in TypeScript a `Prisma.Decimal`, in the API a string with two decimals through the `Decimal` scalar (prisma/schema.prisma, src/models/decimal.scalar.ts).

Amounts are stored as `DECIMAL(18, 2)` and returned as strings with two
decimals, `"5723.68"`. The reason is the constraint on the balance: the
database has to refuse a negative one, and it can only do that on a value
that is exact. With the `Float` / `DOUBLE PRECISION` of the template,
PostgreSQL 17 refuses a legitimate sequence. Deposit `0.30`, withdraw
`0.10`, withdraw `0.20`: the last one fails with `violates check constraint`,
because `0.3 - 0.1 - 0.2` is `-2.8e-17` in binary floating point. With
`DECIMAL(18, 2)` the same sequence ends at exactly `0.00`.

With `Float`, the README output would carry numbers instead of strings,
`"balance": "5723.68"` would become `"balance": 5723.68`, and every sum
would have to be rounded on the way out. Without that rounding, the January
income of Alice's first account, a deposit of 0.10 and one of 0.20, would
read `0.30000000000000004`.

Integer kopecks would be exact as well. They were not chosen because the API
would then talk in cents, and every amount of the reference data would need
converting. Nothing foreseeable would change this decision. A limit per
account, which the project does not have, would be the next constraint to
add.

## Primary keys and seed data

Chosen: `SERIAL` ids. The data migration inserts rows with explicit ids, and a later migration moves every sequence past the highest id in use (prisma/migrations/20261217194705_advance_sequences_after_seed).

On the first insert after the seed, the application failed with
`duplicate key value violates unique constraint "transactions_pkey"`. The
data migration inserts ids 1 to 70 by hand, which leaves the sequence at its
start, so the next automatic id was 1 again, and 1 was taken.

It was handled with a new migration that calls `setval` for the three
sequences from the highest id in each table. The applied data migration was
not edited, as the Prisma conventions ask. For an empty table `MAX(id)` is
`NULL` and `setval` with `NULL` changes nothing, so the migration is safe on
a database without the reference data. The alternative, `GENERATE ... AS
IDENTITY` columns, would have needed the same step.

## Balance and available

Chosen: `balance` is a stored column that the mutations keep equal to completed incoming minus completed outgoing transactions; `available` is `balance` minus outgoing `HELD` transactions that have no child yet (src/wallet/wallet.service.ts, src/wallet/balance.ts).

`balance` counts `COMPLETED` transactions only, incoming minus outgoing.
`HELD` and `FAILED` transactions move no money. The balance is stored rather
than computed on read, because the database can only enforce
`balance >= 0` on a value it holds.

`available` is what may still be spent: the balance minus the money that an
open hold reserves. A hold is an outgoing `HELD` transaction, and it is open
while it has no child. A child settles it: a `COMPLETED` child captured it,
and that money is already out of the balance; a `FAILED` child released it.
An incoming `HELD` transaction reserves nothing: money that has not arrived
cannot be spent.

The example is Alice's account 101 in the reference data. Its balance is
`5723.68` and `5423.68` is available. Transaction 22 (300.00 to the store,
`HELD`, no child) reserves the difference. Holds 4, 23 and 25 reserve
nothing, because transactions 5, 24 and 26 are their children. The incoming
hold 27 (1000.00) counts towards neither.

A rule about partial captures would change this. Hold 23 reserved 80.00 and
its child captured 64.50; the remaining 15.50 is treated as released.

## Monthly stats

Chosen: by UTC month; income is completed deposits from outside the system, expense is every completed outgoing transaction, transfers between own accounts included and refunds not netted; stats are per account, so never mix currencies (src/wallet/balance.ts).

Months are cut in UTC, the time zone the database sessions run in (see
"Time zones"). The reference data probes the boundaries on purpose:
transaction 10 is at `2026-01-31 23:59:59.999Z`, and transactions 11 and 58
change month depending on whether they are read in UTC or in their local
time. In UTC, 10 ends in January, 11 in February and 58 in January 2026.

Income is money that enters from outside the system, which is a deposit. A
transfer from another account is not income, not even the salary from "Acme
Payroll" (transaction 7).

Expense is every completed outgoing transaction: a withdrawal, and a
transfer to another account of the same user as well, because that money
leaves the account. Alice's transfer from her first USD account to her
second (transaction 6) is an expense of the first.

A refund is a transfer from the store back to the customer, so it is neither
income nor a reduction of the expense: transaction 9 returns 50.00 of
transaction 8, and the expense of 199.99 stands. A chargeback would be
treated the same way. Netting refunds and chargebacks against the expense of
the month they arrive in would be the first change to make.

Every account has one currency, and the stats are computed per account, so
they never mix currencies. A currency exchange is two transactions, one per
account: transaction 19 takes 1100.00 out of Alice's USD account, and
transaction 20 brings 1012.00 into her EUR account.

## Mutations and concurrency

Chosen: each operation is one database transaction that locks its account rows with `SELECT ... FOR UPDATE` in ascending id order, checks the available amount, changes balances with atomic increment and decrement, and appends the ledger row; `CHECK (balance >= 0)` on `accounts.balance`; `idempotencyKey` has a unique index and a repeated key returns the first transaction; nothing is kept in process memory and nginx spreads requests with `least_conn` (src/wallet/wallet.service.ts, prisma/migrations/20261218110701_decimal_money_and_stored_balance, nginx.conf).

What stops two concurrent withdrawals from overdrawing an account is the row
lock in the database. Each operation runs in one transaction that first
locks the rows of its accounts with `SELECT ... FOR UPDATE`. Two operations
on the same account wait for each other, on whichever replica they arrive,
and the second one reads the balance the first one committed.

The locks are taken one account at a time in ascending id order. That is
what keeps two opposite transfers of the same pair from waiting for each
other forever: 100 such transfers, 50 in each direction through two
application instances, all went through.

Behind the check in the code there are two more guards in the database. The
`CHECK` constraint refuses a negative balance even where a check is missing.
The unique index on `idempotencyKey` lets only the first of two requests with
the same key through; the other one gets the first one's transaction back.

The load test sends 100 simultaneous withdrawals of 30.00 from an account
holding 1000.00 and accepts one outcome only: exactly 33 go through and
10.00 are left. CI runs it against the Docker stack with two replicas behind
nginx, and `node tests/load/against-stack.mjs` runs it against any started
stack.

The alternative was tried first: a lock per account in the Node process, and
nginx pinning each client to one replica. It failed. The same two
withdrawals, one sent to each process, took the account to -200 in 1 of 5
attempts. Sticky sessions do not close the gap, since `ip_hash` pins a whole
/24 network rather than a client, and one account can be used from two
networks at once. A cache of balances in the process memory would go stale
on the other replica for just as long.

An optimistic check with a retry would be the alternative to consider if the
row locks ever became a throughput problem. They were not one at 100
simultaneous withdrawals on a single account, which took about one second in
all.

## Nested data in GraphQL

Chosen: `@ResolveField` resolvers with per-request DataLoaders for `User.accounts` and `Account.transactions`; `available` and `monthlyStats` derive from the same loaded transactions, `balance` is the stored column (src/users/loaders.ts, src/users/users.resolver.ts, src/users/accounts.resolver.ts).

A user is loaded by `UserService.getUser(name)` with one query that returns
the user's own columns. `accounts` is resolved by a field resolver that
calls a DataLoader, and so is `transactions`; `available` and `monthlyStats`
are field resolvers that read the same transactions the loader has already
fetched. Each DataLoader batches the keys of a request and fetches them with
one query: the accounts of every user of the request with
`WHERE user_id IN (...)`, and the transactions of every account of the
request with one query over `account_from` and `account_to`.

For the README query, which asks for a user with accounts and monthly stats
but without transactions, two queries hit the database: one for the user,
one for the accounts. No transaction is read.

Adding `transactions` makes it four: the user, the accounts, the
transactions of all the accounts in one batch, and their children in
another. The children are read because an open hold is told apart by having
none. Five more users with two accounts each leave all of these counts
unchanged, which a test checks.

The alternative in the template loaded the whole aggregate with one `include`
in `getUser`. It is one call, but it reads every transaction of every
account on every request, also when the client asks for the balances only.
`balance` needs no loading at all, since it is a column.

Aggregating the stats in SQL instead of TypeScript would be the next step if
an account grew to tens of thousands of transactions.

## Database initialization

Chosen: `prisma migrate deploy` runs once, as the one-off `migrate` service of docker-compose.yml, before any replica starts; the replicas never migrate (docker-compose.yml, Dockerfile, .github/workflows/ci.yml).

The migrations run in Docker, as a service of their own. `migrate` starts
once the database is healthy, runs `prisma migrate deploy` from an image
that holds the Prisma CLI, and exits. The replicas depend on it with
`service_completed_successfully`, so they start only after it has succeeded,
and it is not restarted (`restart: "no"`), so a failed migration stops the
deployment instead of being retried behind the running app. In CI the same
service plays the same part, and the test suites apply the migrations to
their own database themselves.

When two replicas start at the same time, neither of them touches the
schema. With the template's approach, a migration in the start command of
every replica, both would run the Prisma CLI against the same database at
once. Prisma takes an advisory lock around `migrate deploy`, so the second
one would wait and then find nothing to do: it works, and nothing is gained
by it. It costs a slower start for every replica, a migration failure that
keeps every replica from starting, and a rollback that brings up old code
against a new schema with no step in between.

Running the migrations exactly once is what the one-off service gives: one
container, one exit code that the deployment can see.

## Dockerfile

Chosen: four stages; the server image holds only the production dependencies, `dist` and the config, runs as `node` with `CMD ["node", "dist/main"]`; a separate image holds the Prisma CLI, the schema and the migrations for the one-off `migrate` service; the committed Prisma client is not regenerated in the build; healthcheck every 17 s (Dockerfile).

The final server image contains the `node:22-alpine` base with `make`, the
compiled application in `dist`, and `node_modules` reduced to the
production dependencies: 177 MB, among them no Prisma CLI and no TypeScript.
It runs as the user `node`, since the app listens on port 3917 and writes
nothing to disk. Node is PID 1, so the `SIGTERM` of `docker stop` reaches it
and the shutdown hooks run; on `docker compose stop app` both replicas
exited with code 0.

Measured: the server image is 442 MB, and a replica answers its first
request 1 to 2 seconds after its container starts. Docker reports it healthy
at its first probe, a few seconds later.

The image for migrations is 967 MB, because the Prisma CLI brings its schema
engine, a studio and a local PostgreSQL. That is of little consequence: it
runs once per deployment and is not what the replicas run.

Two details took a measurement to get right. A single stage with every
dependency, as the template's Docker skill asks, gave a 969 MB server image.
And the production dependencies have to be installed on their own with
`npm ci --omit=dev --omit=optional`: pruning the full installation keeps the
packages that are both development dependencies and optional peers of
production ones, the Prisma CLI and TypeScript among them, at 452 MB.
The only production optional dependency that `--omit=optional` costs is
`pg-cloudflare`, which is for Cloudflare Workers.

A smaller image still would need `node:22-alpine` to be swapped for a slim
variant or distroless base, at the price of the `make` the team's tooling
expects and of a shell to debug with.

## Template conventions

Chosen: followed decisions, git-commit, nestjs, prisma and testing as written, and `numberScalarMode: 'integer'` of nestjs-graphql; not followed: wallet (amounts, locking, caching), the migrations-at-start and the single-stage Dockerfile of docker, the no-DataLoader and plain-`@Field()` rules of nestjs-graphql, and the monorepo with CQRS of architecture.

A convention was kept when it held up, and not followed when it contradicted
the assignment or failed when measured.

Kept:

- port 3917 and the shutdown hooks (nestjs);
- `numberScalarMode: 'integer'` (nestjs-graphql);
- the generated client committed with the schema, data changes as
  migrations, and no edit to an applied migration (prisma);
- specs under `tests/` only, mirroring the source tree, with Jest configured
  in the `jest` section of `package.json` (testing);
- the commit format with the `Changelog:` trailer (git-commit);
- the rules for this file (decisions).

Not followed, each for a measured or assigned reason:

- plain `number` amounts (wallet) lose cents under a constraint;
- locks and a cache in process memory (wallet) do not reach across replicas;
- migrations run from every starting replica (docker) are a deployment step
  in disguise;
- a single-stage Dockerfile (docker) shipped the development toolchain in a
  969 MB image, and its reason, the migrations at start, is gone;
- loading everything eagerly with no DataLoader (nestjs-graphql) reads
  transactions nobody asked for, and "plain `@Field()`" cannot hold for a
  field of a nullable type, which needs an explicit type function;
- a gateway and two services over TCP with CQRS everywhere (architecture)
  does not fit an application deployed as two replicas behind one load
  balancer.

## What I delegated

Chosen: the implementation, the tests, the deployment files and this text, the requirements and the decisions that overrode the conventions are the owner's;
the result is checked by CI and by the scripts under tests/.

Decided by the owner: what the assignment asks for, and every point on which
it overrides the conventions of the template, namely exact decimal amounts,
row locks in the database with a `CHECK` constraint and atomic updates,
DataLoader for accounts and transactions, and migrations run once by a
separate job.

Implemented manually: the implementation (schema, migrations, services,
resolvers, loaders), the tests of every kind, the Docker, nginx and CI
files.

How the result is checked: by CI on every push, and by the scripts under
`tests/`; both are in the repository for anyone to run. CI
(`.github/workflows/ci.yml`) runs lint, the type check and a comparison of
the committed Prisma client with the schema, then the unit tests, then the
integration, e2e, concurrency and load suites on a PostgreSQL service, and
last the Docker stack itself: built, started with two replicas behind nginx,
checked for two healthy replicas, sent 100 simultaneous withdrawals, and
brought down. By hand, against `make up`, the same withdrawals come from
`node tests/load/against-stack.mjs`, and the k6 script is a second
generator. The place of a check in person is that run: a green CI job and
the output of the two scripts are the evidence to keep.

## Time zones

Chosen: the application's database sessions run in UTC (`-c timezone=UTC` on the connection pool), and months are cut in UTC (src/prisma/prisma.service.ts, src/wallet/balance.ts).

`@prisma/adapter-pg` reads a `timestamptz` as the text PostgreSQL renders it
in, and replaces its UTC offset with `+00:00`. That is only right when the
session itself runs in UTC. On a server whose time zone is Europe/Moscow, a
transaction stored at `09:00:00+00` came back as `12:00:00Z`, and a
transaction at `2026-01-31 23:59:59.999Z` landed in February in the monthly
stats.

The official `postgres` image defaults to UTC, so Docker would not have
shown it. A developer's database, or a managed one, might. The time zone is
therefore set on the pool, and the app no longer depends on the server's
default. A test checks `SHOW timezone` on an app connection and a round trip
of the last millisecond of January; it fails on a server outside UTC without
the setting.

Storing local times, or cutting the months in the user's zone, would need a
zone per user, which the data model does not have. A zone per account or per
user would be the reason to revisit this.

## Tests

Chosen: Jest with ts-jest for ESM, configured in the `jest` section of package.json; unit tests mock Prisma with jest-mock-extended; integration, e2e, concurrency and load suites boot the application in-process against PostgreSQL with supertest and autocannon; the test files run in a seeded random order; a k6 script and a Node script run against a started stack (tests/).

Jest is the convention, and with `--experimental-vm-modules` and ts-jest it
runs the ESM sources. Vitest 5 was tried first and crashed on every
TypeScript file in the environment the project was built in.

The unit tests mock Prisma with `jest-mock-extended`, which types the mock as
the real client, and check the rules that matter on their own: amount
validation, insufficient funds, a currency mismatch, the order of the row
locks, idempotency. They need nothing but Node and run in two seconds.

The other suites need a real PostgreSQL, because row locks and decimal
arithmetic do not behave the same way elsewhere, and SQLite has neither.
They boot the application in-process, which keeps the whole run under ten
seconds, and every test creates and removes its own data.

The test files run in a random order on every run, with the seed printed, so
that a file that only passes because another one ran first is caught; the
order can be replayed with `JEST_SHUFFLE_SEED`.

Load is generated by autocannon in a test and, by the same code, as a script
against a running stack; k6 is the second generator. Testcontainers would
make the database self-contained, but it needs Docker on the machine that
runs the tests, which this one did not have at the time.
