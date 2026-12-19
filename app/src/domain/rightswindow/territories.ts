/**
 * RightsWindow — Territory Hierarchy, Channel Membership & UTC Date Interval Algebra
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 */

import {
  CHANNELS,
  COMPETITOR_CATEGORIES,
  TERRITORIES,
  type Channel,
  type CompetitorCategory,
  type Id,
  type IsoDate,
  type RightsGrant,
  type Territory,
} from './types';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const TERRITORY_SET = new Set<string>(TERRITORIES);
const CHANNEL_SET = new Set<string>(CHANNELS);
const COMPETITOR_CATEGORY_SET = new Set<string>(COMPETITOR_CATEGORIES);

/** Hierarchy expansion: GLOBAL covers all territories; EU covers EU and DACH. */
const TERRITORY_EXPANSION: Readonly<Record<Territory, readonly Territory[]>> = {
  GLOBAL: ['GLOBAL', 'US', 'UK', 'EU', 'DACH', 'APAC'],
  EU: ['EU', 'DACH'],
  US: ['US'],
  UK: ['UK'],
  DACH: ['DACH'],
  APAC: ['APAC'],
};

export function isTerritory(value: unknown): value is Territory {
  return typeof value === 'string' && TERRITORY_SET.has(value);
}

export function isChannel(value: unknown): value is Channel {
  return typeof value === 'string' && CHANNEL_SET.has(value);
}

export function isCompetitorCategory(value: unknown): value is CompetitorCategory {
  return typeof value === 'string' && COMPETITOR_CATEGORY_SET.has(value);
}

/** Returns all territories covered by `territory` under the GLOBAL ⊃ EU ⊃ DACH hierarchy. */
export function expandTerritory(territory: Territory): readonly Territory[] {
  return TERRITORY_EXPANSION[territory];
}

/** True iff `parent` covers `child` under GLOBAL ⊃ EU ⊃ DACH. */
export function territoryCovers(parent: Territory, child: Territory): boolean {
  if (parent === child) return true;
  if (parent === 'GLOBAL') return true;
  if (parent === 'EU' && child === 'DACH') return true;
  return false;
}

/**
 * True iff two territory scopes intersect (symmetric).
 * Used for competitor exclusivity intersection checks so a DACH restriction flags both
 * DACH and pan-EU/GLOBAL launches (fail-closed).
 */
export function territoriesOverlap(a: Territory, b: Territory): boolean {
  return territoryCovers(a, b) || territoryCovers(b, a);
}

/**
 * Computes the effective set of territories covered by a grant:
 *   Expand(territories) \ Expand(excludedTerritories).
 */
export function effectiveGrantTerritories(
  territories: readonly Territory[],
  excludedTerritories?: readonly Territory[],
): Territory[] {
  const covered = new Set<Territory>();
  for (const t of territories) {
    for (const expanded of expandTerritory(t)) {
      covered.add(expanded);
    }
  }
  if (excludedTerritories) {
    for (const ex of excludedTerritories) {
      for (const expanded of expandTerritory(ex)) {
        covered.delete(expanded);
      }
    }
  }
  return TERRITORIES.filter((t) => covered.has(t));
}

/**
 * True iff a grant with `(territories, excludedTerritories)` covers `requiredTerritory`.
 * Any territory (or ancestor) in `excludedTerritories` overrides inherited coverage:
 * - `EU \ DACH` covers `EU` (EU outside DACH), not `DACH`.
 * - `GLOBAL \ APAC` covers everything except `APAC`.
 * - `GLOBAL \ EU` excludes both `EU` and `DACH`.
 */
export function grantCoversTerritory(
  territories: readonly Territory[],
  excludedTerritories: readonly Territory[] | undefined,
  requiredTerritory: Territory,
): boolean {
  const included = territories.some((t) => territoryCovers(t, requiredTerritory));
  if (!included) return false;
  if (excludedTerritories && excludedTerritories.some((ex) => territoryCovers(ex, requiredTerritory))) {
    return false;
  }
  return true;
}

/** True iff a grant with `(channels, excludedChannels)` covers `requiredChannel`. */
export function grantCoversChannel(
  channels: readonly Channel[],
  excludedChannels: readonly Channel[] | undefined,
  requiredChannel: Channel,
): boolean {
  if (!channels.includes(requiredChannel)) return false;
  if (excludedChannels && excludedChannels.includes(requiredChannel)) return false;
  return true;
}

/** True iff `grant` covers the `(territory, channel)` 2D slice. */
export function grantCoversSlice(
  grant: Pick<RightsGrant, 'territories' | 'excludedTerritories' | 'channels' | 'excludedChannels'>,
  territory: Territory,
  channel: Channel,
): boolean {
  return (
    grantCoversTerritory(grant.territories, grant.excludedTerritories, territory) &&
    grantCoversChannel(grant.channels, grant.excludedChannels, channel)
  );
}

// ---------------------------------------------------------------------------
// UTC Calendar Date Math (YYYY-MM-DD)
// ---------------------------------------------------------------------------

/** Validates a strict YYYY-MM-DD calendar date (rejects e.g. 2026-02-29, 2026-04-31). */
export function isValidIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/** Converts a valid ISO calendar date to UTC day index (days since 1970-01-01). */
export function isoDateToDayNumber(dateIso: IsoDate): number {
  if (!isValidIsoDate(dateIso)) {
    throw new Error(`Invalid ISO calendar date: "${dateIso}"`);
  }
  const match = ISO_DATE_RE.exec(dateIso)!;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.floor(ms / MS_PER_DAY);
}

/** Converts a UTC day index back to YYYY-MM-DD. */
export function dayNumberToIsoDate(dayNumber: number): IsoDate {
  if (!Number.isInteger(dayNumber)) {
    throw new Error(`Day number must be an integer, received: ${dayNumber}`);
  }
  return new Date(dayNumber * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Adds a signed integer number of calendar days to an ISO date (leap-year safe, UTC). */
export function addDaysToIsoDate(dateIso: IsoDate, deltaDays: number): IsoDate {
  if (!Number.isInteger(deltaDays)) {
    throw new Error(`deltaDays must be an integer, received: ${deltaDays}`);
  }
  return dayNumberToIsoDate(isoDateToDayNumber(dateIso) + deltaDays);
}

/** Signed day difference `toIso - fromIso` (positive when `toIso > fromIso`). */
export function diffDaysIso(fromIso: IsoDate, toIso: IsoDate): number {
  return isoDateToDayNumber(toIso) - isoDateToDayNumber(fromIso);
}

export function compareIsoDates(a: IsoDate, b: IsoDate): number {
  return isoDateToDayNumber(a) - isoDateToDayNumber(b);
}

/** Epoch ms for `YYYY-MM-DDT00:00:00.000Z`. */
export function isoDateStartOfDayMs(dateIso: IsoDate): number {
  if (!isValidIsoDate(dateIso)) {
    throw new Error(`Invalid ISO calendar date: "${dateIso}"`);
  }
  return Date.parse(`${dateIso}T00:00:00.000Z`);
}

/** Epoch ms for `YYYY-MM-DDT23:59:59.999Z` (matches Jira workflow validator `earliestExpiryMs`). */
export function isoDateEndOfDayMs(dateIso: IsoDate): number {
  if (!isValidIsoDate(dateIso)) {
    throw new Error(`Invalid ISO calendar date: "${dateIso}"`);
  }
  return Date.parse(`${dateIso}T23:59:59.999Z`);
}

/** True iff two closed ISO calendar date intervals `[aFrom, aUntil]` and `[bFrom, bUntil]` overlap. */
export function dateIntervalsOverlap(
  aFromIso: IsoDate,
  aUntilIso: IsoDate,
  bFromIso: IsoDate,
  bUntilIso: IsoDate,
): boolean {
  if (
    !isValidIsoDate(aFromIso) ||
    !isValidIsoDate(aUntilIso) ||
    !isValidIsoDate(bFromIso) ||
    !isValidIsoDate(bUntilIso)
  ) {
    return false;
  }
  const aStart = isoDateToDayNumber(aFromIso);
  const aEnd = isoDateToDayNumber(aUntilIso);
  const bStart = isoDateToDayNumber(bFromIso);
  const bEnd = isoDateToDayNumber(bUntilIso);
  if (aStart > aEnd || bStart > bEnd) return false;
  return aStart <= bEnd && bStart <= aEnd;
}

// ---------------------------------------------------------------------------
// Closed UTC Day Interval Union Coverage
// ---------------------------------------------------------------------------

export interface DateIntervalGrant {
  grantId?: Id;
  validFromIso: IsoDate;
  validUntilIso: IsoDate;
}

export interface MergedDateInterval {
  startDay: number;
  endDay: number;
  validFromIso: IsoDate;
  validUntilIso: IsoDate;
  sourceGrantIds: Id[];
}

export interface IntervalUnionCoverageResult {
  covered: boolean;
  requiredDays: number;
  coveredDays: number;
  uncoveredDays: number;
  /** Effective contiguous covering interval when covered, or best reference interval when uncovered. */
  effectiveValidFromIso?: IsoDate;
  effectiveValidUntilIso?: IsoDate;
  referenceGrantId?: Id;
  failureKind?: 'WINDOW_EXPIRED' | 'WINDOW_NOT_YET_ACTIVE';
  mergedIntervals: MergedDateInterval[];
}

/**
 * Merges valid closed UTC day intervals, coalescing overlapping AND directly adjacent
 * calendar-day intervals (e.g. Jan 1..10 + Jan 11..20 -> Jan 1..20 with zero gap).
 */
export function mergeDateIntervals(intervals: readonly DateIntervalGrant[]): MergedDateInterval[] {
  const normalized: Array<{ startDay: number; endDay: number; grantId?: Id }> = [];
  for (const item of intervals) {
    if (!isValidIsoDate(item.validFromIso) || !isValidIsoDate(item.validUntilIso)) {
      continue;
    }
    const startDay = isoDateToDayNumber(item.validFromIso);
    const endDay = isoDateToDayNumber(item.validUntilIso);
    if (startDay > endDay) continue;
    normalized.push({ startDay, endDay, grantId: item.grantId });
  }

  if (normalized.length === 0) return [];

  normalized.sort((a, b) => a.startDay - b.startDay || a.endDay - b.endDay);

  const merged: MergedDateInterval[] = [];
  for (const cur of normalized) {
    const prev = merged[merged.length - 1];
    if (prev && cur.startDay <= prev.endDay + 1) {
      if (cur.endDay > prev.endDay) {
        prev.endDay = cur.endDay;
        prev.validUntilIso = dayNumberToIsoDate(cur.endDay);
      }
      if (cur.grantId && !prev.sourceGrantIds.includes(cur.grantId)) {
        prev.sourceGrantIds.push(cur.grantId);
      }
    } else {
      merged.push({
        startDay: cur.startDay,
        endDay: cur.endDay,
        validFromIso: dayNumberToIsoDate(cur.startDay),
        validUntilIso: dayNumberToIsoDate(cur.endDay),
        sourceGrantIds: cur.grantId ? [cur.grantId] : [],
      });
    }
  }

  return merged;
}

/**
 * Checks whether the union of `intervals` covers every UTC calendar day in
 * `[requiredStartIso, requiredEndIso]` with zero gaps.
 */
export function evaluateIntervalUnionCoverage(
  intervals: readonly DateIntervalGrant[],
  requiredStartIso: IsoDate,
  requiredEndIso: IsoDate,
): IntervalUnionCoverageResult {
  if (!isValidIsoDate(requiredStartIso) || !isValidIsoDate(requiredEndIso)) {
    return {
      covered: false,
      requiredDays: 0,
      coveredDays: 0,
      uncoveredDays: 1,
      failureKind: 'WINDOW_EXPIRED',
      mergedIntervals: [],
    };
  }

  const reqStart = isoDateToDayNumber(requiredStartIso);
  const reqEnd = isoDateToDayNumber(requiredEndIso);
  if (reqStart > reqEnd) {
    return {
      covered: false,
      requiredDays: 0,
      coveredDays: 0,
      uncoveredDays: 1,
      failureKind: 'WINDOW_EXPIRED',
      mergedIntervals: [],
    };
  }

  const requiredDays = reqEnd - reqStart + 1;
  const mergedIntervals = mergeDateIntervals(intervals);

  if (mergedIntervals.length === 0) {
    return {
      covered: false,
      requiredDays,
      coveredDays: 0,
      uncoveredDays: requiredDays,
      failureKind: 'WINDOW_EXPIRED',
      mergedIntervals,
    };
  }

  // Because merged intervals are disjoint and separated by >= 1 uncovered day,
  // [reqStart, reqEnd] is fully covered iff a single merged interval contains it.
  const covering = mergedIntervals.find((m) => m.startDay <= reqStart && m.endDay >= reqEnd);
  if (covering) {
    return {
      covered: true,
      requiredDays,
      coveredDays: requiredDays,
      uncoveredDays: 0,
      effectiveValidFromIso: covering.validFromIso,
      effectiveValidUntilIso: covering.validUntilIso,
      referenceGrantId: covering.sourceGrantIds[0],
      mergedIntervals,
    };
  }

  let coveredDays = 0;
  for (const m of mergedIntervals) {
    const ovStart = Math.max(reqStart, m.startDay);
    const ovEnd = Math.min(reqEnd, m.endDay);
    if (ovStart <= ovEnd) {
      coveredDays += ovEnd - ovStart + 1;
    }
  }
  const uncoveredDays = requiredDays - coveredDays;

  // Distinguish WINDOW_NOT_YET_ACTIVE vs WINDOW_EXPIRED deterministically:
  // - If all grants start after reqStart AND (all start after reqEnd, OR some grant covers reqEnd),
  //   the launch is starting before rights become active.
  const allStartAfterReqStart = mergedIntervals.every((m) => m.startDay > reqStart);
  const someCoversReqEnd = mergedIntervals.some((m) => m.startDay <= reqEnd && m.endDay >= reqEnd);
  const allStartAfterReqEnd = mergedIntervals.every((m) => m.startDay > reqEnd);

  if (allStartAfterReqStart && (allStartAfterReqEnd || someCoversReqEnd)) {
    const earliestFuture = mergedIntervals[0];
    return {
      covered: false,
      requiredDays,
      coveredDays,
      uncoveredDays,
      effectiveValidFromIso: earliestFuture.validFromIso,
      effectiveValidUntilIso: earliestFuture.validUntilIso,
      referenceGrantId: earliestFuture.sourceGrantIds[0],
      failureKind: 'WINDOW_NOT_YET_ACTIVE',
      mergedIntervals,
    };
  }

  // Otherwise expired (or gapped before reqEnd): choose the interval covering reqStart,
  // or the overlapping interval with the earliest end inside the window, or the latest expired grant.
  const coveringStart = mergedIntervals.find((m) => m.startDay <= reqStart && m.endDay >= reqStart);
  const overlapping = mergedIntervals.filter((m) => m.startDay <= reqEnd && m.endDay >= reqStart);
  const expiredBefore = mergedIntervals.filter((m) => m.endDay < reqStart);
  const reference =
    coveringStart ??
    overlapping[0] ??
    expiredBefore[expiredBefore.length - 1] ??
    mergedIntervals[0];

  return {
    covered: false,
    requiredDays,
    coveredDays,
    uncoveredDays,
    effectiveValidFromIso: reference.validFromIso,
    effectiveValidUntilIso: reference.validUntilIso,
    referenceGrantId: reference.sourceGrantIds[0],
    failureKind: 'WINDOW_EXPIRED',
    mergedIntervals,
  };
}
