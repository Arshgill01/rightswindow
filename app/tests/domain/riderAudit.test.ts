import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  auditRightsRider,
  createPresetCampaign,
} from '../../src/domain/rightswindow';
import type { RightsRiderAmendment } from '../../src/domain/rightswindow/types';

describe('riderAudit (Solver 4 — Structured 4D Agency Rider Amendments)', () => {
  it('supports RESTRICT_WINDOW scoped to specific territories/channels without harming unrelated grants', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const result = auditRightsRider(snapshot, {
      riderSourceText: 'Restrict AUD-12 EU Paid Social window to end 2026-01-11.',
      amendments: [
        {
          id: 'c-restrict',
          kind: 'RESTRICT_WINDOW',
          clauseText: 'AUD-12 EU Paid Social ends 2026-01-11.',
          assetId: 'AUD-12',
          territories: ['EU'],
          channels: ['PAID_SOCIAL'],
          newValidUntilIso: '2026-01-11',
        },
      ],
    });

    assert.equal(result.validClauseCount, 1);
    assert.equal(result.unparsedOrInvalidClauseCount, 0);
    // MKT-104 ends Jan 10 (cleared), MKT-103 is UK (cleared), MKT-101 is US (cleared)
    // MKT-105 (EU, ends Jan 12) and MKT-106 (EU, ends Jan 13) are newly blocked!
    assert.deepEqual(result.newlyBlockedLaunchIds, ['MKT-105', 'MKT-106']);
    assert.equal(result.deltaMediaAtRiskUsd, 550_000);
    assert.equal(result.recommendedSwapPlan?.bestSwapPlan.swaps[0].toAssetId, 'AUD-19');
  });

  it('supports EXTEND_WINDOW restoring an expired launch after a slip clause', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const result = auditRightsRider(snapshot, {
      riderSourceText: 'MKT-104 slips +6d, but agency extends AUD-12 EMEA window through 2026-01-31.',
      amendments: [
        {
          id: 'c-slip',
          kind: 'SLIP_LAUNCH_DATE',
          clauseText: 'Slip MKT-104 by +6d.',
          launchId: 'MKT-104',
          slipDays: 6,
        },
        {
          id: 'c-ext',
          kind: 'EXTEND_WINDOW',
          clauseText: 'Extend AUD-12 EMEA window through 2026-01-31.',
          assetId: 'AUD-12',
          territories: ['UK', 'EU'],
          channels: ['PAID_SOCIAL', 'WEB'],
          newValidUntilIso: '2026-01-31',
        },
      ],
    });

    assert.equal(result.validClauseCount, 2);
    // Clause 1 exposed $1.4M, then Clause 2 restored all 4 EMEA launches!
    assert.equal(result.clauseFindings[0].exposedMediaUsd, 1_400_000);
    assert.equal(result.newlyBlockedLaunchIds.length, 0);
    assert.equal(result.deltaMediaAtRiskUsd, 0);
    assert.equal(result.afterClearedLaunchCount, result.beforeClearedLaunchCount);
  });

  it('supports EXCLUDE_TERRITORY_CHANNEL, REVOKE_ASSET, ADD_EXCLUSIVITY, and REQUIRE_RELEASE_REVERIFICATION', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');

    // EXCLUDE_TERRITORY_CHANNEL
    const exclRes = auditRightsRider(snapshot, {
      riderSourceText: 'Exclude DACH Paid Social from AUD-12.',
      amendments: [
        {
          id: 'c-excl-tc',
          kind: 'EXCLUDE_TERRITORY_CHANNEL',
          clauseText: 'Exclude DACH Paid Social on AUD-12.',
          assetId: 'AUD-12',
          territories: ['DACH'],
          channels: ['PAID_SOCIAL'],
        },
      ],
    });
    assert.deepEqual(exclRes.newlyBlockedLaunchIds, ['MKT-104']);
    assert.equal(exclRes.deltaMediaAtRiskUsd, 400_000);

    // ADD_EXCLUSIVITY
    const addExclRes = auditRightsRider(snapshot, {
      riderSourceText: 'Add AI_CLOUD exclusivity on AUD-12 in US Broadcast.',
      amendments: [
        {
          id: 'c-add-excl',
          kind: 'ADD_EXCLUSIVITY',
          clauseText: 'AI_CLOUD exclusivity on AUD-12 in US Broadcast.',
          assetId: 'AUD-12',
          competitorCategory: 'AI_CLOUD',
          competitorName: 'OmniCloud Corp',
          territories: ['US'],
          channels: ['BROADCAST'],
          newValidFromIso: '2026-01-01',
          newValidUntilIso: '2026-02-01',
        },
      ],
    });
    assert.deepEqual(addExclRes.newlyBlockedLaunchIds, ['MKT-101']);
    assert.equal(addExclRes.deltaMediaAtRiskUsd, 1_900_000);

    // REQUIRE_RELEASE_REVERIFICATION -> fail-closed UNKNOWN_MISSING_RELEASE
    const reverRes = auditRightsRider(snapshot, {
      riderSourceText: 'Require legal re-verification of VO-01.',
      amendments: [
        {
          id: 'c-reverify',
          kind: 'REQUIRE_RELEASE_REVERIFICATION',
          clauseText: 'Hold VO-01 pending union re-verification.',
          assetId: 'VO-01',
        },
      ],
    });
    assert.equal(reverRes.newlyBlockedLaunchIds.length, 5); // MKT-101, 103, 104, 105, 106
    assert.equal(reverRes.deltaMediaAtRiskUsd, 3_300_000);
    assert.ok(reverRes.launchDeltas.every((d) => d.afterState === 'UNKNOWN_MISSING_RELEASE'));

    // REVOKE_ASSET -> LICENSE_REVOKED
    const revRes = auditRightsRider(snapshot, {
      riderSourceText: 'Full revocation of AUD-12.',
      amendments: [
        {
          id: 'c-rev',
          kind: 'REVOKE_ASSET',
          clauseText: 'Revoke AUD-12 immediately.',
          assetId: 'AUD-12',
        },
      ],
    });
    assert.equal(revRes.newlyBlockedLaunchIds.length, 5);
    assert.ok(revRes.launchDeltas.every((d) => d.afterState === 'LICENSE_REVOKED'));
  });

  it('handles conflicting clauses deterministically in clause order (extend then revoke)', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const result = auditRightsRider(snapshot, {
      riderSourceText: 'Clause 1 extends AUD-12; Clause 2 revokes AUD-12.',
      amendments: [
        {
          id: 'c1',
          kind: 'EXTEND_WINDOW',
          clauseText: 'Extend AUD-12 through June 30.',
          assetId: 'AUD-12',
          newValidUntilIso: '2026-06-30',
        },
        {
          id: 'c2',
          kind: 'REVOKE_ASSET',
          clauseText: 'Revoke AUD-12 due to disputed master ownership.',
          assetId: 'AUD-12',
        },
      ],
    });
    assert.equal(result.validClauseCount, 2);
    assert.equal(result.clauseFindings[0].newlyBlockedLaunchIds.length, 0);
    assert.equal(result.clauseFindings[1].newlyBlockedLaunchIds.length, 5);
    assert.equal(result.afterClearedLaunchCount, 0);
  });

  it('fails closed on unknown asset IDs, unknown launch IDs, and invalid/inverted ISO dates', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const badAmendments: RightsRiderAmendment[] = [
      {
        id: 'bad-asset',
        kind: 'REVOKE_ASSET',
        clauseText: 'Revoke non-existent asset.',
        assetId: 'AUD-999',
      },
      {
        id: 'bad-launch',
        kind: 'SLIP_LAUNCH_DATE',
        clauseText: 'Slip non-existent launch.',
        launchId: 'MKT-999',
        slipDays: 4,
      },
      {
        id: 'bad-date',
        kind: 'RESTRICT_WINDOW',
        clauseText: 'Invalid leap day 2026-02-29.',
        assetId: 'AUD-12',
        newValidUntilIso: '2026-02-29',
      },
      {
        id: 'inverted-date',
        kind: 'EXTEND_WINDOW',
        clauseText: 'Inverted dates.',
        assetId: 'AUD-12',
        newValidFromIso: '2026-03-01',
        newValidUntilIso: '2026-02-01',
      },
    ];

    const result = auditRightsRider(snapshot, {
      riderSourceText: 'Invalid rider test',
      amendments: badAmendments,
    });

    assert.equal(result.validClauseCount, 0);
    assert.equal(result.unparsedOrInvalidClauseCount, 4);
    assert.equal(result.deltaMediaAtRiskUsd, 0);
    assert.ok(result.clauseFindings.every((f) => !f.applied && Boolean(f.validationError)));
    assert.ok(/Fail-closed/.test(result.summary));
  });

  it('rejects malformed territories, channels, missing required fields, and unsupported amendment kinds fail-closed', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const badAmendments = [
      {
        id: 'bad-terr',
        kind: 'EXCLUDE_TERRITORY_CHANNEL',
        clauseText: 'Invalid territory',
        assetId: 'AUD-12',
        territories: ['MARS'],
      },
      {
        id: 'bad-chan',
        kind: 'EXCLUDE_TERRITORY_CHANNEL',
        clauseText: 'Invalid channel',
        assetId: 'AUD-12',
        channels: ['TELEPATHY'],
      },
      {
        id: 'missing-excl-fields',
        kind: 'ADD_EXCLUSIVITY',
        clauseText: 'Missing dates & territories',
        assetId: 'AUD-12',
        competitorCategory: 'AUTOMOTIVE',
      },
      {
        id: 'bad-kind',
        kind: 'DELETE_EVERYTHING',
        clauseText: 'Unsupported kind',
        assetId: 'AUD-12',
      },
    ] as unknown as RightsRiderAmendment[];

    const result = auditRightsRider(snapshot, {
      riderSourceText: 'Malformed fields test',
      amendments: badAmendments,
    });
    assert.equal(result.validClauseCount, 0);
    assert.equal(result.unparsedOrInvalidClauseCount, 4);
  });

  it('applies valid clauses while isolating and reporting invalid clauses in a mixed rider', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const result = auditRightsRider(snapshot, {
      riderSourceText: 'Mixed valid + invalid rider',
      amendments: [
        {
          id: 'valid-slip',
          kind: 'SLIP_LAUNCH_DATE',
          clauseText: 'MKT-104 slips +6d.',
          launchId: 'MKT-104',
          slipDays: 6,
        },
        {
          id: 'unknown-asset',
          kind: 'REVOKE_ASSET',
          clauseText: 'Revoke unknown asset XXX-01.',
          assetId: 'XXX-01',
        },
      ],
    });

    assert.equal(result.validClauseCount, 1);
    assert.equal(result.unparsedOrInvalidClauseCount, 1);
    assert.equal(result.clauseFindings[0].applied, true);
    assert.equal(result.clauseFindings[1].applied, false);
    assert.match(result.clauseFindings[1].validationError ?? '', /Unknown assetId/);
    assert.equal(result.deltaMediaAtRiskUsd, 1_400_000);
  });

  it('respects computeRemediation=false by skipping Solver 3 invocation', () => {
    const { snapshot } = createPresetCampaign('q1-global-launch');
    const result = auditRightsRider(snapshot, {
      riderSourceText: 'Slip only without remediation plan',
      computeRemediation: false,
      amendments: [
        {
          id: 'c1',
          kind: 'SLIP_LAUNCH_DATE',
          clauseText: 'MKT-104 +6d',
          launchId: 'MKT-104',
          slipDays: 6,
        },
      ],
    });
    assert.equal(result.recommendedSwapPlan, undefined);
    assert.equal(result.deltaMediaAtRiskUsd, 1_400_000);
  });
});
