import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import {
  formatReport,
  runWithdrawalLoad,
  type WithdrawalReport,
} from './concurrent-withdrawals.mjs';
import {
  createWallet,
  migrateTestDatabase,
  removeWallet,
  removeWallets,
  startApp,
  type StartedApp,
  type Wallet,
} from '../setup/app.js';

const PREFIX = 'load-';

describe('Load: concurrent withdrawals', () => {
  let app: StartedApp;
  let wallet: Wallet;

  /** What every run must show, latency aside. */
  function expectSound(
    report: WithdrawalReport,
    accepted: number,
    endBalance: string,
  ) {
    console.log(formatReport(report));
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.requests).toBe(100);
    expect(report.transportErrors).toBe(0);
    expect(report.non2xx).toBe(0);
    expect(report.accepted).toBe(accepted);
    expect(report.endBalance).toBe(endBalance);
    expect(report.expectedEndBalance).toBe(endBalance);
    // A sanity bound, loose enough for shared CI runners.
    expect(report.latencyMs.p99).toBeLessThan(10_000);
  }

  beforeAll(async () => {
    await migrateTestDatabase();
    app = await startApp({ listen: true });
    await removeWallets(app.prisma, PREFIX);
  });

  beforeEach(async () => {
    wallet = await createWallet(app.prisma, PREFIX, ['USD']);
  });

  afterEach(async () => {
    await removeWallet(app.prisma, wallet);
  });

  afterAll(async () => {
    await app.stop();
  });

  it('100 withdrawals of 30.00 from 1000.00: 33 get through and 10.00 is left', async () => {
    const report = await runWithdrawalLoad({
      url: app.url as string,
      accountId: wallet.accounts[0],
      count: 100,
      amount: '30.00',
      fund: '1000.00',
    });

    expectSound(report, 33, '10.00');
  });

  it('100 withdrawals that exactly empty the account: all get through, 0.00 is left', async () => {
    const report = await runWithdrawalLoad({
      url: app.url as string,
      accountId: wallet.accounts[0],
      count: 100,
      amount: '10.00',
      fund: '1000.00',
    });

    expectSound(report, 100, '0.00');
  });
});
