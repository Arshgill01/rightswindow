import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';

import {
  auditRightsRider,
  computeMinCostSwap,
  createPresetCampaign,
  evaluateCampaignClearance,
  listPresetCatalog,
  simulateDateSlip,
  verifyAuditChain,
  verifyClearanceCertificate,
} from '../../src/domain/rightswindow';

describe('performance benchmarks & zero-Forge / zero-Node purity guardrails', () => {
  it('solves q1-global-launch full pipeline (clearance + slip + B&B swap + rider + ledger) in < 15 ms', () => {
    const { snapshot, genesisEvents } = createPresetCampaign('q1-global-launch');

    // Warmup JIT
    evaluateCampaignClearance(snapshot);
    simulateDateSlip(snapshot, { launchId: 'MKT-104', slipDays: 6 });

    const runs = 10;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      const summary = evaluateCampaignClearance(snapshot);
      simulateDateSlip(snapshot, { launchId: 'MKT-104', slipDays: 6, includeSwapPreview: true });
      auditRightsRider(snapshot, {
        riderSourceText: 'Benchmark rider',
        amendments: [
          {
            id: 'b1',
            kind: 'SLIP_LAUNCH_DATE',
            clauseText: '+6d',
            launchId: 'MKT-104',
            slipDays: 6,
          },
        ],
      });
      verifyAuditChain(snapshot.campaignId, genesisEvents);
      verifyClearanceCertificate(summary.launchEvaluations['MKT-104'].certificate, snapshot);
    }
    const avgMs = (performance.now() - t0) / runs;
    assert.ok(avgMs < 15, `Expected q1-global-launch full solve < 15 ms, got ${avgMs.toFixed(2)} ms`);
  });

  it('solves summer-brand-rebrand full pipeline in < 15 ms', () => {
    const { snapshot, genesisEvents } = createPresetCampaign('summer-brand-rebrand');
    evaluateCampaignClearance(snapshot);
    computeMinCostSwap(snapshot);

    const runs = 10;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      evaluateCampaignClearance(snapshot);
      computeMinCostSwap(snapshot);
      simulateDateSlip(snapshot, { launchId: 'BRD-203', slipDays: 5 });
      verifyAuditChain(snapshot.campaignId, genesisEvents);
    }
    const avgMs = (performance.now() - t0) / runs;
    assert.ok(avgMs < 15, `Expected summer-brand-rebrand solve < 15 ms, got ${avgMs.toFixed(2)} ms`);
  });

  it('solves holiday-broadcast full pipeline in < 15 ms', () => {
    const { snapshot, genesisEvents } = createPresetCampaign('holiday-broadcast');
    evaluateCampaignClearance(snapshot);
    computeMinCostSwap(snapshot);

    const runs = 10;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      evaluateCampaignClearance(snapshot);
      computeMinCostSwap(snapshot);
      simulateDateSlip(snapshot, { launchId: 'HOL-301', slipDays: 3 });
      verifyAuditChain(snapshot.campaignId, genesisEvents);
    }
    const avgMs = (performance.now() - t0) / runs;
    assert.ok(avgMs < 15, `Expected holiday-broadcast solve < 15 ms, got ${avgMs.toFixed(2)} ms`);
  });

  it('enforces ZERO @forge/* or Node-only imports across all files in app/src/domain/rightswindow/', () => {
    const srcDomainDir = path.resolve(process.cwd(), 'src/domain/rightswindow');
    const files = fs.readdirSync(srcDomainDir).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length >= 10, `Expected >= 10 domain TS files, found ${files.length}`);

    const forbiddenPatterns = [
      /from\s+['"]@forge\//,
      /from\s+['"]node:/,
      /require\(\s*['"](@forge\/|node:|crypto|fs|path|os|child_process)/,
      /from\s+['"](crypto|fs|path|os|child_process|buffer)['"]/,
      /\bBuffer\./,
    ];

    for (const file of files) {
      const raw = fs.readFileSync(path.join(srcDomainDir, file), 'utf8');
      // Strip block and line comments so JSDoc notes do not false-positive on code checks
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const pattern of forbiddenPatterns) {
        assert.equal(
          pattern.test(code),
          false,
          `Forbidden runtime dependency ${pattern} found in ${file}`,
        );
      }
    }

    assert.equal(listPresetCatalog().length, 3);
  });
});
