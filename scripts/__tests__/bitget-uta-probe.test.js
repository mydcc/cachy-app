// scripts/__tests__/bitget-uta-probe.test.js
import { runZeroBalanceTests, runFundedAccountTests } from '../scripts/bitget-uta-probe';

describe('Bitget UTA Probe Tests', () => {
  describe('Zero Balance Verification', () => {
    it('should verify initial zero balance state', async () => {
      await runZeroBalanceTests();
    });
  });

  describe('Funded Account Verification', () => {
    it('should verify open→flat and replace-vs-delta behavior', async () => {
      await runFundedAccountTests();
    });
  });
});