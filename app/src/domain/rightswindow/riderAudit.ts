/**
 * RightsWindow — Solver 4: Structured 4D Agency Rights Rider Audit Solver
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 * Validates every structured 4D amendment fail-closed, computes clause-attributed
 * before-vs-after campaign breakage, and invokes Solver 3 for a remediation swap plan.
 */

import { evaluateCampaignClearance } from './clearance';
import {
  applyDateSlipToSnapshot,
  cloneCampaignSnapshot,
  computeMinCostSwap,
} from './optimizer';
import { applyGrantRevocation } from './simulator';
import {
  compareIsoDates,
  grantCoversChannel,
  grantCoversTerritory,
  isChannel,
  isCompetitorCategory,
  isTerritory,
  isValidIsoDate,
} from './territories';
import type {
  CampaignSnapshot,
  Channel,
  Id,
  IsoDate,
  LaunchSlipDelta,
  RightsGrant,
  RightsRiderAmendment,
  RightsRiderAmendmentKind,
  RightsRiderAuditResult,
  RightsRiderClauseFinding,
  Territory,
} from './types';

export const MAX_RIDER_SLIP_DAYS = 3650;

export interface AuditRightsRiderInput {
  riderSourceText: string;
  amendments: RightsRiderAmendment[];
  launchKeyOrId?: string;
  computeRemediation?: boolean;
  /** Optional set of inaccessible launch IDs to treat identically to unknown launches (fail-closed). */
  inaccessibleLaunchIds?: ReadonlySet<Id>;
}

const VALID_AMENDMENT_KINDS = new Set<RightsRiderAmendmentKind>([
  'EXTEND_WINDOW',
  'RESTRICT_WINDOW',
  'EXCLUDE_TERRITORY_CHANNEL',
  'REVOKE_ASSET',
  'ADD_EXCLUSIVITY',
  'REQUIRE_RELEASE_REVERIFICATION',
  'SLIP_LAUNCH_DATE',
]);

function validateAmendment(
  snapshot: CampaignSnapshot,
  amendment: RightsRiderAmendment,
  inaccessibleLaunchIds?: ReadonlySet<Id>,
): string | null {
  if (!amendment || typeof amendment !== 'object') {
    return 'Amendment entry must be a structured object.';
  }
  if (!amendment.id || typeof amendment.id !== 'string') {
    return 'Amendment is missing a valid id.';
  }
  if (!amendment.clauseText || typeof amendment.clauseText !== 'string') {
    return `Amendment "${amendment.id}" is missing clauseText.`;
  }
  if (!VALID_AMENDMENT_KINDS.has(amendment.kind)) {
    return `Unsupported amendment kind "${String(amendment.kind)}".`;
  }

  if (amendment.territories !== undefined) {
    if (!Array.isArray(amendment.territories) || amendment.territories.some((t) => !isTerritory(t))) {
      return `Amendment "${amendment.id}" contains invalid territory values.`;
    }
  }
  if (amendment.channels !== undefined) {
    if (!Array.isArray(amendment.channels) || amendment.channels.some((c) => !isChannel(c))) {
      return `Amendment "${amendment.id}" contains invalid channel values.`;
    }
  }
  if (amendment.newValidFromIso !== undefined && !isValidIsoDate(amendment.newValidFromIso)) {
    return `Amendment "${amendment.id}" has invalid newValidFromIso "${amendment.newValidFromIso}".`;
  }
  if (amendment.newValidUntilIso !== undefined && !isValidIsoDate(amendment.newValidUntilIso)) {
    return `Amendment "${amendment.id}" has invalid newValidUntilIso "${amendment.newValidUntilIso}".`;
  }
  if (
    amendment.newValidFromIso &&
    amendment.newValidUntilIso &&
    compareIsoDates(amendment.newValidFromIso, amendment.newValidUntilIso) > 0
  ) {
    return `Amendment "${amendment.id}" has inverted date window ${amendment.newValidFromIso} > ${amendment.newValidUntilIso}.`;
  }

  if (amendment.kind === 'SLIP_LAUNCH_DATE') {
    if (!amendment.launchId || typeof amendment.launchId !== 'string') {
      return `SLIP_LAUNCH_DATE amendment "${amendment.id}" requires launchId.`;
    }
    const matchedLaunch = snapshot.launches.find(
      (l) => l.id === amendment.launchId || l.launchCode === amendment.launchId || l.jiraIssueKey === amendment.launchId,
    );
    if (!matchedLaunch || inaccessibleLaunchIds?.has(matchedLaunch.id)) {
      return `Launch not found or inaccessible (fail-closed).`;
    }
    if (
      typeof amendment.slipDays !== 'number' ||
      !Number.isInteger(amendment.slipDays) ||
      Math.abs(amendment.slipDays) > MAX_RIDER_SLIP_DAYS
    ) {
      return `SLIP_LAUNCH_DATE amendment "${amendment.id}" requires an integer slipDays between -${MAX_RIDER_SLIP_DAYS} and ${MAX_RIDER_SLIP_DAYS}.`;
    }
    return null;
  }

  // All non-slip amendments target an atomic asset
  if (!amendment.assetId) {
    return `${amendment.kind} amendment "${amendment.id}" requires assetId.`;
  }
  const asset = snapshot.assets.find((a) => a.id === amendment.assetId);
  if (!asset) {
    return `Unknown assetId "${amendment.assetId}" (fail-closed).`;
  }

  switch (amendment.kind) {
    case 'EXTEND_WINDOW':
    case 'RESTRICT_WINDOW':
      if (!amendment.newValidFromIso && !amendment.newValidUntilIso) {
        return `${amendment.kind} amendment "${amendment.id}" requires newValidFromIso and/or newValidUntilIso.`;
      }
      return null;
    case 'EXCLUDE_TERRITORY_CHANNEL':
      if ((amendment.territories?.length ?? 0) === 0 && (amendment.channels?.length ?? 0) === 0) {
        return `EXCLUDE_TERRITORY_CHANNEL amendment "${amendment.id}" requires territories and/or channels.`;
      }
      return null;
    case 'REVOKE_ASSET':
    case 'REQUIRE_RELEASE_REVERIFICATION':
      return null;
    case 'ADD_EXCLUSIVITY':
      if (!amendment.competitorCategory || !isCompetitorCategory(amendment.competitorCategory)) {
        return `ADD_EXCLUSIVITY amendment "${amendment.id}" requires a valid competitorCategory.`;
      }
      if (!amendment.territories?.length || !amendment.channels?.length) {
        return `ADD_EXCLUSIVITY amendment "${amendment.id}" requires non-empty territories and channels.`;
      }
      if (!amendment.newValidFromIso || !amendment.newValidUntilIso) {
        return `ADD_EXCLUSIVITY amendment "${amendment.id}" requires both newValidFromIso and newValidUntilIso.`;
      }
      return null;
  }
}

function grantMatchesFilter(
  grant: RightsGrant,
  territories?: readonly Territory[],
  channels?: readonly Channel[],
): boolean {
  const terrMatch =
    !territories ||
    territories.length === 0 ||
    territories.some((t) => grantCoversTerritory(grant.territories, grant.excludedTerritories, t));
  const chanMatch =
    !channels ||
    channels.length === 0 ||
    channels.some((c) => grantCoversChannel(grant.channels, grant.excludedChannels, c));
  return terrMatch && chanMatch;
}

function applyWindowRestriction(
  grants: readonly RightsGrant[],
  amendmentId: Id,
  territories?: readonly Territory[],
  channels?: readonly Channel[],
  newValidFromIso?: IsoDate,
  newValidUntilIso?: IsoDate,
): RightsGrant[] {
  const scoped = (territories?.length ?? 0) > 0 || (channels?.length ?? 0) > 0;
  const next: RightsGrant[] = [];

  for (const g of grants) {
    if (!isValidIsoDate(g.validFromIso) || !isValidIsoDate(g.validUntilIso)) continue;

    if (scoped && !grantMatchesFilter(g, territories, channels)) {
      next.push(g);
      continue;
    }

    const restrictedFrom =
      newValidFromIso && compareIsoDates(newValidFromIso, g.validFromIso) > 0
        ? newValidFromIso
        : g.validFromIso;
    const restrictedUntil =
      newValidUntilIso && compareIsoDates(newValidUntilIso, g.validUntilIso) < 0
        ? newValidUntilIso
        : g.validUntilIso;

    if (!scoped) {
      if (compareIsoDates(restrictedFrom, restrictedUntil) <= 0) {
        next.push({
          ...g,
          validFromIso: restrictedFrom,
          validUntilIso: restrictedUntil,
        });
      }
      continue;
    }

    // Preserve unaffected territory/channel complement via exact 2D set difference
    const preservedComplement = applyGrantRevocation([g], territories, channels);
    next.push(...preservedComplement);

    // Add restricted slice covering only the matching (territories x channels) with tighter window
    if (compareIsoDates(restrictedFrom, restrictedUntil) <= 0) {
      const restrictedTerritories =
        territories && territories.length > 0
          ? territories.filter((t) =>
              grantCoversTerritory(g.territories, g.excludedTerritories, t),
            )
          : [...g.territories];
      const restrictedChannels =
        channels && channels.length > 0
          ? channels.filter((c) => grantCoversChannel(g.channels, g.excludedChannels, c))
          : [...g.channels];

      if (restrictedTerritories.length > 0 && restrictedChannels.length > 0) {
        next.push({
          id: `${g.id}:restrict:${amendmentId}`,
          grantLabel: g.grantLabel ? `${g.grantLabel} (restricted)` : undefined,
          territories: restrictedTerritories,
          excludedTerritories:
            territories && territories.length > 0 ? undefined : g.excludedTerritories,
          channels: restrictedChannels,
          excludedChannels: channels && channels.length > 0 ? undefined : g.excludedChannels,
          validFromIso: restrictedFrom,
          validUntilIso: restrictedUntil,
        });
      }
    }
  }

  return next;
}

function applySingleAmendment(
  snapshot: CampaignSnapshot,
  amendment: RightsRiderAmendment,
): { snapshot: CampaignSnapshot; directlyAffectedLaunchIds: Id[] } {
  if (amendment.kind === 'SLIP_LAUNCH_DATE') {
    const launch = snapshot.launches.find(
      (l) =>
        l.id === amendment.launchId ||
        l.launchCode === amendment.launchId ||
        l.jiraIssueKey === amendment.launchId,
    )!;
    const slipped = applyDateSlipToSnapshot(snapshot, launch.id, amendment.slipDays!, true);
    return {
      snapshot: slipped.snapshot,
      directlyAffectedLaunchIds: slipped.affectedLaunchIds,
    };
  }

  const next = cloneCampaignSnapshot(snapshot);
  const asset = next.assets.find((a) => a.id === amendment.assetId)!;

  switch (amendment.kind) {
    case 'EXTEND_WINDOW': {
      let matched = false;
      for (const g of asset.grants) {
        if (!grantMatchesFilter(g, amendment.territories, amendment.channels)) continue;
        matched = true;
        if (
          amendment.newValidFromIso &&
          compareIsoDates(amendment.newValidFromIso, g.validFromIso) < 0
        ) {
          g.validFromIso = amendment.newValidFromIso;
        }
        if (
          amendment.newValidUntilIso &&
          compareIsoDates(amendment.newValidUntilIso, g.validUntilIso) > 0
        ) {
          g.validUntilIso = amendment.newValidUntilIso;
        }
      }
      if (
        !matched &&
        amendment.territories?.length &&
        amendment.channels?.length &&
        amendment.newValidFromIso &&
        amendment.newValidUntilIso
      ) {
        asset.grants.push({
          id: `grant:rider:${amendment.id}`,
          grantLabel: `Rider Extension (${amendment.id})`,
          territories: [...amendment.territories],
          channels: [...amendment.channels],
          validFromIso: amendment.newValidFromIso,
          validUntilIso: amendment.newValidUntilIso,
        });
      }
      break;
    }

    case 'RESTRICT_WINDOW': {
      asset.grants = applyWindowRestriction(
        asset.grants,
        amendment.id,
        amendment.territories,
        amendment.channels,
        amendment.newValidFromIso,
        amendment.newValidUntilIso,
      );
      break;
    }

    case 'EXCLUDE_TERRITORY_CHANNEL': {
      asset.grants = applyGrantRevocation(
        asset.grants,
        amendment.territories,
        amendment.channels,
        amendment.newValidFromIso,
      );
      break;
    }

    case 'REVOKE_ASSET': {
      asset.releaseStatus = 'REVOKED';
      break;
    }

    case 'ADD_EXCLUSIVITY': {
      asset.exclusivityRestrictions.push({
        id: `excl:rider:${amendment.id}`,
        category: amendment.competitorCategory!,
        competitorName: amendment.competitorName ?? amendment.competitorCategory!,
        territories: [...amendment.territories!],
        channels: [...amendment.channels!],
        validFromIso: amendment.newValidFromIso!,
        validUntilIso: amendment.newValidUntilIso!,
        clauseReference: amendment.id,
      });
      break;
    }

    case 'REQUIRE_RELEASE_REVERIFICATION': {
      asset.releaseStatus = 'PENDING_LEGAL';
      break;
    }
  }

  return { snapshot: next, directlyAffectedLaunchIds: [] };
}

/**
 * Audits structured 4D rider amendments extracted from an agency email/amendment PDF,
 * failing closed on any invalid clause, attributing before-vs-after campaign breakage to
 * each clause, and computing an optimal remediation swap plan via Solver 3.
 */
export function auditRightsRider(
  snapshot: CampaignSnapshot,
  input: AuditRightsRiderInput,
): RightsRiderAuditResult {
  const computeRemediation = input.computeRemediation ?? true;
  const beforeSummary = evaluateCampaignClearance(snapshot);

  let workingSnapshot = cloneCampaignSnapshot(snapshot);
  let prevSummary = beforeSummary;

  const clauseFindings: RightsRiderClauseFinding[] = [];
  let validClauseCount = 0;
  let unparsedOrInvalidClauseCount = 0;

  for (const amendment of input.amendments) {
    const validationError = validateAmendment(
      workingSnapshot,
      amendment,
      input.inaccessibleLaunchIds,
    );
    if (validationError) {
      unparsedOrInvalidClauseCount++;
      clauseFindings.push({
        amendmentId: amendment?.id ?? 'invalid-clause',
        kind: amendment?.kind ?? 'RESTRICT_WINDOW',
        applied: false,
        validationError,
        clauseText: amendment?.clauseText ?? '',
        impactedLaunchIds: [],
        newlyBlockedLaunchIds: [],
        exposedMediaUsd: 0,
      });
      continue;
    }

    validClauseCount++;
    const applied = applySingleAmendment(workingSnapshot, amendment);
    workingSnapshot = applied.snapshot;
    const nextSummary = evaluateCampaignClearance(workingSnapshot);

    const impactedSet = new Set<Id>(applied.directlyAffectedLaunchIds);
    if (amendment.assetId) {
      for (const lId of prevSummary.assetUsageIndex[amendment.assetId]?.launchIds ?? []) {
        impactedSet.add(lId);
      }
    }

    const newlyBlockedByClause: Id[] = [];
    let exposedMediaUsd = 0;

    for (const launch of workingSnapshot.launches) {
      const prevEv = prevSummary.launchEvaluations[launch.id];
      const nextEv = nextSummary.launchEvaluations[launch.id];
      if (
        prevEv.clearanceState !== nextEv.clearanceState ||
        prevEv.violations.length !== nextEv.violations.length
      ) {
        impactedSet.add(launch.id);
      }
      if (prevEv.isCleared && !nextEv.isCleared) {
        newlyBlockedByClause.push(launch.id);
        exposedMediaUsd += launch.mediaBudgetUsd;
      }
    }

    clauseFindings.push({
      amendmentId: amendment.id,
      kind: amendment.kind,
      applied: true,
      clauseText: amendment.clauseText,
      impactedLaunchIds: workingSnapshot.launches
        .filter((l) => impactedSet.has(l.id))
        .map((l) => l.id),
      newlyBlockedLaunchIds: newlyBlockedByClause,
      exposedMediaUsd,
    });

    prevSummary = nextSummary;
  }

  const afterSummary = prevSummary;
  const beforeLaunchesById = new Map(snapshot.launches.map((l) => [l.id, l]));

  const newlyBlockedLaunchIds: Id[] = [];
  const newlyClearedLaunchIds: Id[] = [];
  const launchDeltas: LaunchSlipDelta[] = [];

  for (const afterLaunch of workingSnapshot.launches) {
    const beforeLaunch = beforeLaunchesById.get(afterLaunch.id)!;
    const beforeEv = beforeSummary.launchEvaluations[afterLaunch.id];
    const afterEv = afterSummary.launchEvaluations[afterLaunch.id];

    const datesChanged =
      beforeLaunch.windowStartIso !== afterLaunch.windowStartIso ||
      beforeLaunch.windowEndIso !== afterLaunch.windowEndIso;

    if (beforeEv.isCleared && !afterEv.isCleared) {
      newlyBlockedLaunchIds.push(afterLaunch.id);
    } else if (!beforeEv.isCleared && afterEv.isCleared) {
      newlyClearedLaunchIds.push(afterLaunch.id);
    }

    if (
      datesChanged ||
      beforeEv.clearanceState !== afterEv.clearanceState ||
      beforeEv.violations.length !== afterEv.violations.length
    ) {
      const beforeViolIds = new Set(beforeEv.violations.map((v) => v.id));
      const newViols = afterEv.violations.filter((v) => !beforeViolIds.has(v.id));
      launchDeltas.push({
        launchId: afterLaunch.id,
        launchCode: afterLaunch.launchCode,
        jiraIssueKey: afterLaunch.jiraIssueKey,
        beforeStartIso: beforeLaunch.windowStartIso,
        beforeEndIso: beforeLaunch.windowEndIso,
        afterStartIso: afterLaunch.windowStartIso,
        afterEndIso: afterLaunch.windowEndIso,
        beforeState: beforeEv.clearanceState,
        afterState: afterEv.clearanceState,
        wasCleared: beforeEv.isCleared,
        isClearedAfter: afterEv.isCleared,
        newlyBlocked: beforeEv.isCleared && !afterEv.isCleared,
        mediaBudgetUsd: afterLaunch.mediaBudgetUsd,
        newViolationCount: newViols.length,
        primaryWitnessPath:
          newViols[0]?.witness.formattedPath ??
          afterEv.violations[0]?.witness.formattedPath ??
          '',
        blockingAssetIds: [...afterEv.blockedAssetIds],
      });
    }
  }

  const deltaMediaAtRiskUsd = afterSummary.mediaAtRiskUsd - beforeSummary.mediaAtRiskUsd;

  const recommendedSwapPlan =
    computeRemediation && newlyBlockedLaunchIds.length > 0
      ? computeMinCostSwap(workingSnapshot, {
          targetLaunchIds: newlyBlockedLaunchIds,
          allowCarveOut: true,
        })
      : undefined;

  const summary =
    unparsedOrInvalidClauseCount > 0 && validClauseCount === 0
      ? `Fail-closed rider audit: rejected ${unparsedOrInvalidClauseCount} invalid/unmapped clause(s); no mutations applied.`
      : `Audited ${validClauseCount} valid clause(s)${unparsedOrInvalidClauseCount > 0 ? ` (${unparsedOrInvalidClauseCount} rejected fail-closed)` : ''}: ` +
        `${newlyBlockedLaunchIds.length} newly blocked launch(es), ${newlyClearedLaunchIds.length} newly cleared, ` +
        `net media-at-risk delta ${deltaMediaAtRiskUsd >= 0 ? '+' : '-'}$${Math.abs(deltaMediaAtRiskUsd).toLocaleString('en-US')} ` +
        `($${afterSummary.mediaAtRiskUsd.toLocaleString('en-US')} total at risk).`;

  return {
    campaignId: snapshot.campaignId,
    snapshotRevision: snapshot.revision,
    launchKeyOrId: input.launchKeyOrId,
    riderSourceText: input.riderSourceText,
    validClauseCount,
    unparsedOrInvalidClauseCount,
    clauseFindings,
    beforeClearedLaunchCount: beforeSummary.clearedLaunchCount,
    afterClearedLaunchCount: afterSummary.clearedLaunchCount,
    beforeMediaAtRiskUsd: beforeSummary.mediaAtRiskUsd,
    afterMediaAtRiskUsd: afterSummary.mediaAtRiskUsd,
    deltaMediaAtRiskUsd,
    newlyBlockedLaunchIds,
    newlyClearedLaunchIds,
    launchDeltas,
    recommendedSwapPlan,
    summary,
  };
}
