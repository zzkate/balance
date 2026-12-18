export interface WithdrawalLoadOptions {
  /** Base URL of the GraphQL API, without a path. */
  url: string;
  accountId: number;
  /** Withdrawals sent at once; default 100. */
  count?: number;
  /** Each withdrawal's amount, e.g. "30.00". */
  amount?: string;
  /** Deposited before the run, so that it starts from a known balance; default "1000.00". */
  fund?: string;
  runId?: string;
}

export interface WithdrawalReport {
  url: string;
  accountId: number;
  runId: string;
  count: number;
  amount: string;
  startBalance: string;
  accepted: number;
  endBalance: string;
  expectedEndBalance: string;
  requests: number;
  transportErrors: number;
  non2xx: number;
  latencyMs: { average: number; p50: number; p99: number; max: number };
  durationSeconds: number;
  ok: boolean;
  problems: string[];
}

export function fireWithdrawals(options: {
  url: string;
  accountId: number;
  count: number;
  amount: string;
  runId: string;
}): Promise<{
  requests: { total: number };
  errors: number;
  non2xx: number;
  latency: { average: number; p50: number; p99: number; max: number };
  duration: number;
}>;

export function checkWithdrawals(options: {
  account: {
    id: number;
    balance: string;
    transactions: Array<{
      amount: string;
      status: string;
      accountFromId: number | null;
      idempotencyKey: string | null;
    }>;
  };
  runId: string;
  amount: string;
  startBalance: string;
  /** Start of the idempotency keys of the run; "load-" unless it was a k6 run. */
  keyPrefix?: string;
}): {
  accepted: number;
  endBalance: string;
  expectedEndBalance: string;
  problems: string[];
};

export function runWithdrawalLoad(
  options: WithdrawalLoadOptions,
): Promise<WithdrawalReport>;

export function formatReport(report: WithdrawalReport): string;
