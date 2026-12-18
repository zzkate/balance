// Load test against a running stack, through its public address. With the
// compose stack up, that is nginx in front of the two app replicas:
//
//   node tests/load/against-stack.mjs                       # 100 x 30.00 from 1000.00
//   node tests/load/against-stack.mjs http://localhost:3917 104 200 5.00 500.00
//   node tests/load/against-stack.mjs --verify http://localhost:3917 104 k6-1734 30.00 1000.00
//
// --verify only checks what an earlier run (this script's, or k6's) left
// behind: the run id, the amount of each withdrawal and the balance the
// account had before the run.
import { formatReport, runWithdrawalLoad } from './concurrent-withdrawals.mjs';
import { checkWithdrawals } from './concurrent-withdrawals.mjs';

const [first = 'http://localhost:3917', ...rest] = process.argv.slice(2);

async function readAccount(url, accountId) {
  const response = await fetch(`${url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query:
        '{ users { accounts { id balance transactions { amount status accountFromId idempotencyKey } } } }',
    }),
  });
  const answer = await response.json();
  if (answer.errors?.length)
    throw new Error(answer.errors.map((error) => error.message).join('; '));
  return answer.data.users
    .flatMap((user) => user.accounts)
    .find((account) => account.id === accountId);
}

if (first === '--verify') {
  const [url, accountId, runId, amount, startBalance] = rest;
  // A run of this script has keys "load-<id>-<n>", a k6 run "k6-<id>-<n>".
  const keyPrefix = runId.startsWith('k6-') ? 'k6-' : 'load-';
  const account = await readAccount(url, Number(accountId));
  const check = checkWithdrawals({
    account,
    runId: runId.replace(/^k6-/, ''),
    amount,
    startBalance,
    keyPrefix,
  });
  console.log(
    `account ${account.id}: ${check.accepted} withdrawals, balance ${check.endBalance} (expected ${check.expectedEndBalance})`,
  );
  console.log(
    check.problems.length === 0
      ? 'PASSED'
      : `FAILED: ${check.problems.join('; ')}`,
  );
  process.exit(check.problems.length === 0 ? 0 : 1);
} else {
  const [accountId = '104', count = '100', amount = '30.00', fund = '1000.00'] =
    rest;
  // Account 104 is Alice's GBP account of the reference data, which starts empty.
  const report = await runWithdrawalLoad({
    url: first,
    accountId: Number(accountId),
    count: Number(count),
    amount,
    fund,
  });
  console.log(formatReport(report));
  process.exit(report.ok ? 0 : 1);
}
