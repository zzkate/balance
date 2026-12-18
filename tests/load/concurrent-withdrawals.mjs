// Load test of concurrent withdrawals, done through the public API only, so
// it runs against any stack: the app started in a test, or two replicas
// behind nginx.
import { randomUUID } from 'node:crypto';
import autocannon from 'autocannon';

const WITHDRAW = `mutation ($input: WithdrawInput!) {
  withdraw(input: $input) { transaction { id } account { balance } }
}`;

const cents = (text) => Math.round(Number(text) * 100);
const money = (value) => (value / 100).toFixed(2);

async function graphql(url, query, variables) {
  const response = await fetch(`${url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const answer = await response.json();
  if (answer.errors?.length) {
    throw new Error(
      `${url} answered: ${answer.errors.map((error) => error.message).join('; ')}`,
    );
  }
  return answer.data;
}

/** The account as the API shows it; `users` is the query that reaches it. */
async function readAccount(url, accountId) {
  const { users } = await graphql(
    url,
    '{ users { accounts { id balance transactions { amount status accountFromId idempotencyKey } } } }',
  );
  const account = users
    .flatMap((user) => user.accounts)
    .find((candidate) => candidate.id === accountId);
  if (!account) throw new Error(`Account ${accountId} is not known to ${url}`);
  return account;
}

/**
 * Sends `count` withdrawals at once, one per connection, each with its own
 * idempotency key, and returns autocannon's measurements.
 */
export async function fireWithdrawals({
  url,
  accountId,
  count,
  amount,
  runId,
}) {
  const body = (index) =>
    JSON.stringify({
      query: WITHDRAW,
      variables: {
        input: { accountId, amount, idempotencyKey: `load-${runId}-${index}` },
      },
    });
  let connection = 0;

  return autocannon({
    url: `${url}/graphql`,
    connections: count,
    amount: count,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    setupClient(client) {
      client.setBody(body(connection++ % count));
    },
  });
}

/**
 * Checks what a run left behind. The withdrawals of the run are told apart
 * by their idempotency keys, so a request that was lost or repeated counts
 * once.
 */
export function checkWithdrawals({
  account,
  runId,
  amount,
  startBalance,
  keyPrefix = 'load-',
}) {
  const own = account.transactions.filter(
    (transaction) =>
      transaction.accountFromId === account.id &&
      transaction.status === 'COMPLETED' &&
      transaction.idempotencyKey?.startsWith(`${keyPrefix}${runId}-`),
  );
  const expectedEnd = cents(startBalance) - own.length * cents(amount);
  const problems = [];
  if (cents(account.balance) < 0)
    problems.push(`balance went below zero: ${account.balance}`);
  if (cents(account.balance) !== expectedEnd) {
    problems.push(
      `balance is ${account.balance}, but ${money(expectedEnd)} after ${own.length} withdrawals of ${amount}`,
    );
  }
  if (own.length > Math.floor(cents(startBalance) / cents(amount))) {
    problems.push(
      `${own.length} withdrawals of ${amount} exceed the starting balance ${startBalance}`,
    );
  }
  return {
    accepted: own.length,
    endBalance: account.balance,
    expectedEndBalance: money(expectedEnd),
    problems,
  };
}

/**
 * Funds the account, fires the withdrawals and checks the result.
 */
export async function runWithdrawalLoad({
  url,
  accountId,
  count = 100,
  amount = '30.00',
  fund = '1000.00',
  runId = randomUUID(),
}) {
  const { deposit } = await graphql(
    url,
    `
      mutation ($input: DepositInput!) {
        deposit(input: $input) {
          account {
            balance
          }
        }
      }
    `,
    {
      input: { accountId, amount: fund, idempotencyKey: `load-${runId}-fund` },
    },
  );
  const startBalance = deposit.account.balance;

  const result = await fireWithdrawals({
    url,
    accountId,
    count,
    amount,
    runId,
  });
  const account = await readAccount(url, accountId);
  const check = checkWithdrawals({ account, runId, amount, startBalance });

  const problems = [...check.problems];
  if (result.errors > 0)
    problems.push(`${result.errors} requests failed at the transport level`);
  if (result.non2xx > 0)
    problems.push(`${result.non2xx} answers were not HTTP 2xx`);
  if (result.requests.total !== count) {
    problems.push(
      `${result.requests.total} of ${count} requests were answered`,
    );
  }

  return {
    url,
    accountId,
    runId,
    count,
    amount,
    startBalance,
    accepted: check.accepted,
    endBalance: check.endBalance,
    expectedEndBalance: check.expectedEndBalance,
    requests: result.requests.total,
    transportErrors: result.errors,
    non2xx: result.non2xx,
    latencyMs: {
      average: result.latency.average,
      p50: result.latency.p50,
      p99: result.latency.p99,
      max: result.latency.max,
    },
    durationSeconds: result.duration,
    ok: problems.length === 0,
    problems,
  };
}

/** The report as people read it in a terminal or a CI log. */
export function formatReport(report) {
  const lines = [
    `${report.count} concurrent withdrawals of ${report.amount} from account ${report.accountId} at ${report.url}`,
    `  requests: ${report.requests} answered, ${report.non2xx} non-2xx, ${report.transportErrors} transport errors in ${report.durationSeconds.toFixed(2)} s`,
    `  latency:  average ${report.latencyMs.average.toFixed(1)} ms, p50 ${report.latencyMs.p50.toFixed(1)} ms, p99 ${report.latencyMs.p99.toFixed(1)} ms, max ${report.latencyMs.max.toFixed(1)} ms`,
    `  balance:  ${report.startBalance} -> ${report.endBalance} after ${report.accepted} accepted withdrawals (expected ${report.expectedEndBalance})`,
    report.ok
      ? 'PASSED: the balance adds up and never went below zero'
      : `FAILED: ${report.problems.join('; ')}`,
  ];
  return lines.join('\n');
}
