Wallet
======

Backend for a wallet: NestJS + Prisma + GraphQL + PostgreSQL + Docker.

Every amount of money is an exact decimal, and the database alone keeps the
balances consistent: two replicas behind nginx may take withdrawals of the
same account at the same moment, none of them sends it below zero, and the
balance always adds up to the transactions.

```graphql
query {
  user(name: "Alice") {
    accounts {
      currency
      balance
      available
      monthlyStats {
        month
        income
        expense
        count
      }
    }
  }
}
```

```graphql
mutation {
  withdraw(
    input: { accountId: 101, amount: "30.00", idempotencyKey: "7f0c..." }
  ) {
    account {
      balance
      available
    }
  }
}
```

## Run with Docker

Needs Docker with Compose v2.

```bash
make up     # database, migrations (once), two app replicas, nginx
make down   # stop everything and remove the volumes
```

That starts four services:

| Service   | What it is                                                               |
| --------- | ------------------------------------------------------------------------ |
| `db`      | PostgreSQL 17, the database `balance` on a volume                        |
| `migrate` | runs `prisma migrate deploy` once and exits, before any replica starts   |
| `app`     | the API, two replicas (`deploy.replicas: 2`)                             |
| `nginx`   | load balancer in front of both replicas, published on **localhost:3917** |

- GraphQL: <http://localhost:3917/graphql>
- Schema documentation and an explorer to run queries in: open the same
  address in a browser (Apollo Sandbox). It reads the schema through
  introspection, which Apollo keeps off in production; the stack turns it
  on with `INTROSPECTION=true`. Remove that setting to close it.
- Health: <http://localhost:3917/api/health>
- `docker compose ps` lists `app-1` and `app-2`, both `healthy`, and `migrate`
  as exited with code 0.
- `docker compose logs nginx` shows one line per request, with the replica that
  answered it and how long it took.

`make up` keeps the database between runs; only `make down` removes it.

The database password is `postgres` unless `POSTGRES_PASSWORD` is set, in the
environment or in a `.env` file next to `docker-compose.yml` (special
characters in it must be percent-encoded).

The API is reachable only through nginx, and the database only inside the
stack: neither is published per container.

## Run without Docker

Needs Node 22 and a PostgreSQL the user may create databases in.

```bash
cp .env.example .env           # DATABASE_URL of your PostgreSQL
npm ci
npm run db:deploy              # applies the migrations
npm run start:dev              # http://localhost:3917
```

The port is `3917` (`PORT` overrides it). Browsers may call the API from
`http://localhost:3000`, the frontend dev server; `CORS_ORIGIN` replaces that
list with a comma-separated one of your own, and an empty value allows no
origin at all. A second replica on the same port needs its own address, which
`HOST` sets:

```bash
HOST=127.0.0.2 PORT=3917 npm run start:prod
```

With nginx in front of `127.0.0.1:3917` and `127.0.0.2:3917`, that is the
compose stack by hand.

## The API

Money is the `Decimal` scalar: a string with at most two decimals, returned
with two (`"12.50"`).

| Field                  | Meaning                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `Account.balance`      | money the account holds: completed incoming minus completed outgoing |
| `Account.available`    | what may still be spent: `balance` minus open outgoing holds         |
| `Account.transactions` | all transactions of the account, newest first                        |
| `MonthlyStats`         | by UTC month: income, expense, number of transactions                |

- A hold is an outgoing transaction with the status `HELD`. It is open until a
  transaction refers to it as `parent`: a completed child captured it (the
  money is already out of `balance`), a failed child released it.
- Income is money entering from outside the system (deposits); transfers from
  other accounts are not income. Expense is every completed outgoing
  transaction, withdrawals and transfers alike.
- Mutations take an `input` object: `deposit`, `withdraw`, `transfer`. A
  transfer needs accounts of the same currency.
- `idempotencyKey` is optional. A request repeated with the same key returns
  the first transaction and changes nothing, on either replica.
- Errors carry a code in `extensions`: `BAD_REQUEST` for an amount that is not
  money, insufficient funds, a currency mismatch or a transfer to the same
  account; `NOT_FOUND` for an unknown account.

## `user` of Alice, Bob and Charlie

The reference data of the migrations has Alice, Bob and Charlie. Below are the
answers of the stack started with `docker compose up`, asked through nginx.
The transactions are left out of the query.

```graphql
query {
  user(name: "Alice") {
    name
    accounts {
      currency
      balance
      available
      monthlyStats {
        month
        income
        expense
        count
      }
    }
  }
}
```

```bash
curl -s http://localhost:3917/graphql -H 'Content-Type: application/json' \
  -d '{"query":"query { user(name: \"Alice\") { name accounts { currency balance available monthlyStats { month income expense count } } } }"}' | jq .
```

Balances are what the data migration left; a mutation changes them from then on.
The curl command asks for Alice; `Bob` and `Charlie` give the other two.

<details>
<summary><code>user(name: "Alice")</code></summary>

```json
{
  "data": {
    "user": {
      "name": "Alice",
      "accounts": [
        {
          "currency": "USD",
          "balance": "5723.68",
          "available": "5423.68",
          "monthlyStats": [
            {
              "month": "2025-12",
              "income": "0.00",
              "expense": "0.00",
              "count": 1
            },
            {
              "month": "2026-01",
              "income": "0.30",
              "expense": "1265.66",
              "count": 8
            },
            {
              "month": "2026-02",
              "income": "0.30",
              "expense": "1212.33",
              "count": 9
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "64.50",
              "count": 3
            },
            {
              "month": "2026-12",
              "income": "0.00",
              "expense": "9.97",
              "count": 1
            }
          ]
        },
        {
          "currency": "USD",
          "balance": "501.23",
          "available": "301.23",
          "monthlyStats": [
            {
              "month": "2026-01",
              "income": "0.00",
              "expense": "0.00",
              "count": 1
            },
            {
              "month": "2026-02",
              "income": "1.23",
              "expense": "0.00",
              "count": 1
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "500.00",
              "count": 1
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "972.62",
          "available": "972.62",
          "monthlyStats": [
            {
              "month": "2026-02",
              "income": "0.00",
              "expense": "59.97",
              "count": 4
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "0.10",
              "count": 3
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "monthlyStats": []
        }
      ]
    }
  }
}
```

</details>

<details>
<summary><code>user(name: "Bob")</code></summary>

```json
{
  "data": {
    "user": {
      "name": "Bob",
      "accounts": [
        {
          "currency": "USD",
          "balance": "620.57",
          "available": "560.57",
          "monthlyStats": [
            {
              "month": "2026-01",
              "income": "0.00",
              "expense": "250.00",
              "count": 2
            },
            {
              "month": "2026-02",
              "income": "0.00",
              "expense": "575.25",
              "count": 3
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "489.18",
              "count": 6
            },
            {
              "month": "2026-04",
              "income": "0.00",
              "expense": "400.00",
              "count": 2
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "309.40",
          "available": "309.40",
          "monthlyStats": [
            {
              "month": "2026-02",
              "income": "0.00",
              "expense": "200.00",
              "count": 2
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "0.70",
              "count": 3
            }
          ]
        },
        {
          "currency": "EUR",
          "balance": "150.00",
          "available": "116.67",
          "monthlyStats": [
            {
              "month": "2026-02",
              "income": "0.00",
              "expense": "0.00",
              "count": 1
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "50.00",
              "count": 1
            }
          ]
        }
      ]
    }
  }
}
```

</details>

<details>
<summary><code>user(name: "Charlie")</code></summary>

```json
{
  "data": {
    "user": {
      "name": "Charlie",
      "accounts": [
        {
          "currency": "USD",
          "balance": "1047.23",
          "available": "1047.23",
          "monthlyStats": [
            {
              "month": "2026-01",
              "income": "1000.00",
              "expense": "77.77",
              "count": 3
            },
            {
              "month": "2026-02",
              "income": "0.00",
              "expense": "245.00",
              "count": 2
            },
            {
              "month": "2026-03",
              "income": "0.00",
              "expense": "0.00",
              "count": 1
            }
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "monthlyStats": []
        }
      ]
    }
  }
}
```

</details>

## How consistency is kept

Each mutation is one database transaction:

1. It locks the rows of its accounts, `SELECT … FOR UPDATE`, one statement per
   account in ascending id order. Two operations on the same accounts wait for
   each other, whichever replica they arrive at, and never deadlock.
2. It checks the available amount against the stored balance.
3. It changes the balance with an atomic increment or decrement and appends
   the transaction. All of it commits, or none of it does.

Behind the code, the table `accounts` has `CHECK (balance >= 0)`: the database
refuses a negative balance even where a check is missing. The idempotency key
has a unique index for the same reason.

The application keeps no state in memory: no locks, no cache, no counters.
Every replica is interchangeable, and the load balancer sends each request to
the replica with the fewest requests in flight.

## Schema and data changes

```bash
npm run db:migrate -- --name add_currency_labels
```

`prisma migrate dev` writes a new migration and regenerates the client into
`src/generated/prisma`; commit both with the schema. Never edit a migration
that was applied anywhere, and change data with a migration as well: there is
no seed script. The reference data (Alice, Bob, Charlie and others) lives in
`prisma/migrations/20261201132417_data`.

## Tests

`npm test` runs the unit tests and needs nothing but Node. Every other suite
runs against a PostgreSQL with the migrations applied; they apply the
migrations themselves and create their own data.

| Command                    | Needs      | What it does                                                                |
| -------------------------- | ---------- | --------------------------------------------------------------------------- |
| `npm test`                 | nothing    | the services in isolation; Prisma mocked with `jest-mock-extended`          |
| `npm run test:integration` | PostgreSQL | each query and mutation against the database, query counts, the constraints |
| `npm run test:e2e`         | PostgreSQL | deposit → transfer → withdraw → the user query adds up to the cent          |
| `npm run test:concurrency` | PostgreSQL | 50 and 100 simultaneous withdrawals, two applications on one database       |
| `npm run test:load`        | PostgreSQL | 100 simultaneous withdrawals through HTTP with autocannon                   |
| `npm run test:all`         | PostgreSQL | all of the above                                                            |

The test files run in a random order at every run, so that a suite which only
passes because another one ran first is caught. The run prints its seed; to
replay an order, set `JEST_SHUFFLE_SEED` (`JEST_SHUFFLE=0` restores the
alphabetical order).

The suites read `DATABASE_URL` from the environment or from `.env.test` (see
`.env.test.example`) and default to
`postgresql://postgres:postgres@localhost:5432/balance_test`. The database is
created when it does not exist.

### Load against a running stack

With the compose stack up, so that nginx spreads the requests over both
replicas:

```bash
node tests/load/against-stack.mjs                        # 100 withdrawals of 30.00 from 1000.00
node tests/load/against-stack.mjs http://localhost:3917 104 200 5.00 500.00
```

The script funds the account (104 is Alice's empty GBP account of the
reference data), sends one withdrawal per connection, and checks through the
API that the accepted withdrawals add up and the balance never went below
zero. It exits with 1 when they do not.

The same run with k6, then the same check:

```bash
ACCOUNT_ID=104 AMOUNT=30.00 k6 run tests/load/k6/withdrawals.js     # prints RUN_ID
node tests/load/against-stack.mjs --verify http://localhost:3917 104 <RUN_ID> 30.00 <balance before the run>
```

Each withdrawal carries its own idempotency key, so the check counts a request
that was lost or repeated on the way exactly once.

## Before a commit

`npm run lint`, `npx tsc --noEmit` and `npm test` have to pass, and a
pre-commit hook refuses a commit while a file is not formatted:

```bash
npx prettier --check .       # what the hook runs
npx prettier --write .       # fix it
```

`npm install` installs the hook (`git config core.hooksPath .githooks`);
`git commit --no-verify` skips it.

## Repository layout

```
prisma/            schema, migrations (with the reference data), generated client lives in src/generated
src/wallet/        money: the Decimal rules, the mutation service
src/users/         reading users: service, batch loaders, field resolvers
src/models/        GraphQL types, the Decimal scalar, input validation
src/mutations/     the mutation resolvers
src/common/        validation pipe, GraphQL error codes, the loaders decorator
tests/             unit, integration, e2e, concurrency, load
```

## Assignment notes

The full task description is provided separately. You are responsible for
everything in your final repository, including what came with this template.

Before submitting, answer every `<!-- OWNER: ... -->` block in
[`DECISIONS.md`](DECISIONS.md) yourself, in your own words.
