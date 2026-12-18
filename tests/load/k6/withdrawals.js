// 100 simultaneous withdrawals of one account, one per virtual user.
//
//   ACCOUNT_ID=104 AMOUNT=30.00 k6 run tests/load/k6/withdrawals.js
//
// Fund the account first (a deposit through /graphql) and note its balance.
// The run prints its RUN_ID; check the outcome with it:
//
//   node tests/load/against-stack.mjs --verify http://localhost:3917 104 <RUN_ID> 30.00 <balance before the run>
//
// Each withdrawal carries its own idempotency key, so a request that was
// lost or repeated on the way counts once.
import http from 'k6/http';
import { check } from 'k6';
import { scenario } from 'k6/execution';

const BASE = __ENV.BASE_URL || 'http://localhost:3917';
const ACCOUNT = Number(__ENV.ACCOUNT_ID || 104);
const AMOUNT = __ENV.AMOUNT || '30.00';
const RUN_ID = __ENV.RUN_ID || null;

export const options = {
  scenarios: {
    withdrawals: {
      // One iteration per virtual user, all at once.
      executor: 'shared-iterations',
      vus: 100,
      iterations: 100,
      maxDuration: '2m',
    },
  },
  thresholds: {
    // Every withdrawal must be answered; being refused for lack of funds is
    // an answer, a server error is not.
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
    // A script that fails before sending anything has a 0% error rate; make
    // sure the run really sent its withdrawals.
    http_reqs: ['count==100'],
  },
};

export default function () {
  // The init context runs once per virtual user, so nothing it computes (a
  // clock reading, a counter) is shared: the run id comes from the
  // environment or the scenario's start time, the withdrawal's number from
  // the test-wide iteration counter.
  const runId = RUN_ID ?? String(scenario.startTime);
  if (scenario.iterationInTest === 0) {
    console.log(
      `RUN_ID ${runId}: ${AMOUNT} from account ${ACCOUNT} at ${BASE}`,
    );
  }

  const response = http.post(
    `${BASE}/graphql`,
    JSON.stringify({
      query:
        'mutation ($input: WithdrawInput!) { withdraw(input: $input) { transaction { id } account { balance } } }',
      variables: {
        input: {
          accountId: ACCOUNT,
          amount: AMOUNT,
          idempotencyKey: `k6-${runId}-${scenario.iterationInTest}`,
        },
      },
    }),
    {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'withdraw' },
    },
  );

  check(response, {
    'answered 200': (res) => res.status === 200,
    'refused, if at all, only for lack of funds': (res) => {
      const errors = res.json('errors');
      return (
        !errors ||
        errors.every((error) => error.extensions?.code === 'BAD_REQUEST')
      );
    },
  });
}
