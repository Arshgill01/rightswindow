import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  addDaysToIsoDate,
  compareIsoDates,
  dateIntervalsOverlap,
  dayNumberToIsoDate,
  diffDaysIso,
  effectiveGrantTerritories,
  evaluateIntervalUnionCoverage,
  grantCoversChannel,
  grantCoversSlice,
  grantCoversTerritory,
  isChannel,
  isCompetitorCategory,
  isoDateEndOfDayMs,
  isoDateStartOfDayMs,
  isoDateToDayNumber,
  isTerritory,
  isValidIsoDate,
  mergeDateIntervals,
  territoriesOverlap,
  territoryCovers,
} from '../../src/domain/rightswindow/territories';
import type { Territory } from '../../src/domain/rightswindow/types';

describe('territories & 4D interval algebra', () => {
  it('enforces GLOBAL ⊃ EU ⊃ DACH hierarchy containment accurately', () => {
    const all: Territory[] = ['US', 'UK', 'EU', 'DACH', 'APAC', 'GLOBAL'];
    for (const t of all) {
      assert.equal(territoryCovers('GLOBAL', t), true, `GLOBAL must cover ${t}`);
      assert.equal(territoryCovers(t, t), true, `${t} must cover itself`);
    }

    assert.equal(territoryCovers('EU', 'DACH'), true);
    assert.equal(territoryCovers('DACH', 'EU'), false);
    assert.equal(territoryCovers('EU', 'UK'), false);
    assert.equal(territoryCovers('UK', 'EU'), false);
    assert.equal(territoryCovers('US', 'GLOBAL'), false);
    assert.equal(territoryCovers('APAC', 'EU'), false);
  });

  it('handles territory exclusion algebra including GLOBAL \\ APAC, EU \\ DACH, and GLOBAL \\ EU', () => {
    assert.equal(grantCoversTerritory(['GLOBAL'], ['APAC'], 'US'), true);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['APAC'], 'UK'), true);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['APAC'], 'EU'), true);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['APAC'], 'DACH'), true);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['APAC'], 'APAC'), false);
    assert.deepEqual(effectiveGrantTerritories(['GLOBAL'], ['APAC']), [
      'US',
      'UK',
      'EU',
      'DACH',
      'GLOBAL',
    ]);

    assert.equal(grantCoversTerritory(['EU'], ['DACH'], 'EU'), true);
    assert.equal(grantCoversTerritory(['EU'], ['DACH'], 'DACH'), false);
    assert.equal(grantCoversTerritory(['EU'], ['DACH'], 'UK'), false);
    assert.deepEqual(effectiveGrantTerritories(['EU'], ['DACH']), ['EU']);

    assert.equal(grantCoversTerritory(['GLOBAL'], ['EU'], 'EU'), false);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['EU'], 'DACH'), false);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['EU'], 'US'), true);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['EU'], 'UK'), true);
    assert.equal(grantCoversTerritory(['GLOBAL'], ['EU'], 'APAC'), true);

    assert.deepEqual(effectiveGrantTerritories(['EU'], ['GLOBAL']), []);
  });

  it('validates runtime type guards for Territory, Channel, and CompetitorCategory', () => {
    assert.equal(isTerritory('DACH'), true);
    assert.equal(isTerritory('EMEA'), false);
    assert.equal(isChannel('PAID_SOCIAL'), true);
    assert.equal(isChannel('TIKTOK'), false);
    assert.equal(isCompetitorCategory('AUTOMOTIVE'), true);
    assert.equal(isCompetitorCategory('CRYPTO'), false);
  });

  it('checks symmetric territory overlap for competitor exclusivity', () => {
    assert.equal(territoriesOverlap('EU', 'DACH'), true);
    assert.equal(territoriesOverlap('DACH', 'EU'), true);
    assert.equal(territoriesOverlap('GLOBAL', 'APAC'), true);
    assert.equal(territoriesOverlap('APAC', 'GLOBAL'), true);
    assert.equal(territoriesOverlap('UK', 'EU'), false);
    assert.equal(territoriesOverlap('US', 'DACH'), false);
  });

  it('enforces channel membership minus excludedChannels', () => {
    assert.equal(grantCoversChannel(['WEB', 'PAID_SOCIAL'], ['PAID_SOCIAL'], 'WEB'), true);
    assert.equal(grantCoversChannel(['WEB', 'PAID_SOCIAL'], ['PAID_SOCIAL'], 'PAID_SOCIAL'), false);
    assert.equal(grantCoversChannel(['WEB'], undefined, 'BROADCAST'), false);

    assert.equal(
      grantCoversSlice(
        {
          territories: ['EU'],
          excludedTerritories: ['DACH'],
          channels: ['WEB', 'PAID_SOCIAL'],
          excludedChannels: ['WEB'],
        },
        'EU',
        'PAID_SOCIAL',
      ),
      true,
    );
    assert.equal(
      grantCoversSlice(
        {
          territories: ['EU'],
          excludedTerritories: ['DACH'],
          channels: ['WEB', 'PAID_SOCIAL'],
          excludedChannels: ['WEB'],
        },
        'EU',
        'WEB',
      ),
      false,
    );
  });

  it('validates leap years, rejects impossible calendar dates, and computes UTC boundary ms', () => {
    assert.equal(isValidIsoDate('2024-02-29'), true);
    assert.equal(isValidIsoDate('2000-02-29'), true);
    assert.equal(isValidIsoDate('2026-02-29'), false);
    assert.equal(isValidIsoDate('1900-02-29'), false);
    assert.equal(isValidIsoDate('2026-04-31'), false);
    assert.equal(isValidIsoDate('2026-13-01'), false);
    assert.equal(isValidIsoDate('2026-01-05T00:00:00Z'), false);

    assert.equal(addDaysToIsoDate('2024-02-28', 1), '2024-02-29');
    assert.equal(addDaysToIsoDate('2024-02-28', 2), '2024-03-01');
    assert.equal(addDaysToIsoDate('2026-02-28', 1), '2026-03-01');
    assert.equal(addDaysToIsoDate('2026-01-01', -1), '2025-12-31');
    assert.equal(diffDaysIso('2024-02-28', '2024-03-01'), 2);
    assert.equal(diffDaysIso('2026-02-28', '2026-03-01'), 1);

    const jan14End = isoDateEndOfDayMs('2026-01-14');
    const jan15Start = isoDateStartOfDayMs('2026-01-15');
    assert.equal(jan14End, Date.parse('2026-01-14T23:59:59.999Z'));
    assert.equal(jan15Start - jan14End, 1);
  });

  it('round-trips UTC day numbers cleanly across leap years and throws on non-integers', () => {
    for (const d of ['2024-02-29', '2025-12-31', '2026-01-01', '2026-01-14', '2028-02-29']) {
      assert.equal(dayNumberToIsoDate(isoDateToDayNumber(d)), d);
    }
    assert.throws(() => isoDateToDayNumber('2026-02-29'), /Invalid ISO/);
    assert.throws(() => addDaysToIsoDate('2026-01-05', 1.5), /integer/);
    assert.equal(compareIsoDates('2026-01-10', '2026-01-14') < 0, true);
    assert.equal(compareIsoDates('2026-01-14', '2026-01-14'), 0);
  });

  it('merges overlapping and directly adjacent multi-grant intervals with zero gaps', () => {
    const merged = mergeDateIntervals([
      { grantId: 'g2', validFromIso: '2026-01-11', validUntilIso: '2026-01-20' },
      { grantId: 'g1', validFromIso: '2026-01-01', validUntilIso: '2026-01-10' },
      { grantId: 'g3', validFromIso: '2026-01-15', validUntilIso: '2026-01-25' },
    ]);

    assert.equal(merged.length, 1);
    assert.equal(merged[0].validFromIso, '2026-01-01');
    assert.equal(merged[0].validUntilIso, '2026-01-25');
    assert.deepEqual(merged[0].sourceGrantIds, ['g1', 'g2', 'g3']);

    const cov = evaluateIntervalUnionCoverage(
      [
        { grantId: 'g1', validFromIso: '2026-01-01', validUntilIso: '2026-01-10' },
        { grantId: 'g2', validFromIso: '2026-01-11', validUntilIso: '2026-01-20' },
      ],
      '2026-01-05',
      '2026-01-18',
    );
    assert.equal(cov.covered, true);
    assert.equal(cov.uncoveredDays, 0);
    assert.equal(cov.effectiveValidFromIso, '2026-01-01');
    assert.equal(cov.effectiveValidUntilIso, '2026-01-20');
  });

  it('detects 1-day gaps in multi-grant unions, expired windows, and not-yet-active windows', () => {
    const gapped = evaluateIntervalUnionCoverage(
      [
        { grantId: 'g1', validFromIso: '2026-01-01', validUntilIso: '2026-01-10' },
        { grantId: 'g2', validFromIso: '2026-01-12', validUntilIso: '2026-01-20' },
      ],
      '2026-01-05',
      '2026-01-15',
    );
    assert.equal(gapped.covered, false);
    assert.equal(gapped.uncoveredDays, 1);
    assert.equal(gapped.failureKind, 'WINDOW_EXPIRED');
    assert.equal(gapped.effectiveValidUntilIso, '2026-01-10');

    const future = evaluateIntervalUnionCoverage(
      [{ grantId: 'g1', validFromIso: '2026-01-10', validUntilIso: '2026-01-31' }],
      '2026-01-05',
      '2026-01-15',
    );
    assert.equal(future.covered, false);
    assert.equal(future.uncoveredDays, 5);
    assert.equal(future.failureKind, 'WINDOW_NOT_YET_ACTIVE');
    assert.equal(future.effectiveValidFromIso, '2026-01-10');

    const leap = evaluateIntervalUnionCoverage(
      [
        { grantId: 'g1', validFromIso: '2024-02-25', validUntilIso: '2024-02-28' },
        { grantId: 'g2', validFromIso: '2024-03-01', validUntilIso: '2024-03-05' },
      ],
      '2024-02-27',
      '2024-03-02',
    );
    assert.equal(leap.covered, false);
    assert.equal(leap.uncoveredDays, 1);
  });

  it('handles single-day exact boundary launches (start == end == grant end)', () => {
    const exactBoundary = evaluateIntervalUnionCoverage(
      [{ grantId: 'g1', validFromIso: '2026-01-14', validUntilIso: '2026-01-14' }],
      '2026-01-14',
      '2026-01-14',
    );
    assert.equal(exactBoundary.covered, true);
    assert.equal(exactBoundary.requiredDays, 1);
    assert.equal(exactBoundary.coveredDays, 1);

    const oneDayPast = evaluateIntervalUnionCoverage(
      [{ grantId: 'g1', validFromIso: '2026-01-01', validUntilIso: '2026-01-14' }],
      '2026-01-15',
      '2026-01-15',
    );
    assert.equal(oneDayPast.covered, false);
    assert.equal(oneDayPast.uncoveredDays, 1);
    assert.equal(oneDayPast.failureKind, 'WINDOW_EXPIRED');
  });

  it('fails closed on inverted or malformed grant and required date intervals', () => {
    const invertedReq = evaluateIntervalUnionCoverage(
      [{ grantId: 'g1', validFromIso: '2026-01-01', validUntilIso: '2026-01-31' }],
      '2026-01-20',
      '2026-01-10',
    );
    assert.equal(invertedReq.covered, false);

    const invertedGrant = evaluateIntervalUnionCoverage(
      [{ grantId: 'bad', validFromIso: '2026-01-20', validUntilIso: '2026-01-10' }],
      '2026-01-12',
      '2026-01-15',
    );
    assert.equal(invertedGrant.covered, false);
    assert.equal(invertedGrant.mergedIntervals.length, 0);
  });

  it('checks inclusive date interval overlap boundaries accurately', () => {
    assert.equal(dateIntervalsOverlap('2026-01-01', '2026-01-10', '2026-01-10', '2026-01-20'), true);
    assert.equal(dateIntervalsOverlap('2026-01-01', '2026-01-10', '2026-01-11', '2026-01-20'), false);
    assert.equal(dateIntervalsOverlap('2026-02-29', '2026-03-01', '2026-02-28', '2026-03-01'), false);
  });
});
