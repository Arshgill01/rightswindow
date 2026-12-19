import type {
  AssetKind,
  Channel,
  ClearanceState,
  CompetitorCategory,
  IsoDate,
  ReleaseStatus,
  RightsRiderAmendmentKind,
  RightsViolationKind,
  Territory,
} from '../../../../src/domain/rightswindow/types';

export type ClearanceTone = 'cleared' | 'expiring' | 'blocked';

export function formatUsd(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    const millions = abs / 1_000_000;
    const formatted = Number.isInteger(millions)
      ? millions.toFixed(0)
      : millions.toFixed(2).replace(/\.?0+$/, '');
    return `${sign}$${formatted}M`;
  }
  if (abs >= 10_000) {
    const thousands = abs / 1_000;
    const formatted = Number.isInteger(thousands)
      ? thousands.toFixed(0)
      : thousands.toFixed(1).replace(/\.0$/, '');
    return `${sign}$${formatted}K`;
  }
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

export function formatUsdExact(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}$${Math.round(Math.abs(amount)).toLocaleString('en-US')}`;
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatShortDate(iso: IsoDate | null | undefined, includeYear = false): string {
  if (!iso || iso.length < 10) return 'N/A';
  const [year, monthStr, dayStr] = iso.slice(0, 10).split('-');
  const monthIdx = Number(monthStr) - 1;
  const day = Number(dayStr);
  if (Number.isNaN(monthIdx) || monthIdx < 0 || monthIdx > 11 || Number.isNaN(day)) {
    return iso;
  }
  return includeYear
    ? `${MONTH_NAMES[monthIdx]} ${day}, ${year}`
    : `${MONTH_NAMES[monthIdx]} ${day}`;
}

export function parseIsoDateUtcMs(iso: IsoDate): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00.000Z`);
}

export function addDaysIso(iso: IsoDate, days: number): IsoDate {
  const baseMs = parseIsoDateUtcMs(iso);
  const shifted = new Date(baseMs + days * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

export function daysBetweenIso(fromIso: IsoDate, toIso: IsoDate): number {
  const fromMs = parseIsoDateUtcMs(fromIso);
  const toMs = parseIsoDateUtcMs(toIso);
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function formatTerritoryLabel(territory: Territory): string {
  switch (territory) {
    case 'US':
      return 'United States';
    case 'UK':
      return 'United Kingdom';
    case 'EU':
      return 'European Union';
    case 'DACH':
      return 'Germany / DACH';
    case 'APAC':
      return 'Asia-Pacific';
    case 'GLOBAL':
      return 'Worldwide';
  }
}

export function formatTerritoryShort(territory: Territory): string {
  switch (territory) {
    case 'US':
      return 'US';
    case 'UK':
      return 'UK';
    case 'EU':
      return 'EU';
    case 'DACH':
      return 'Germany (DACH)';
    case 'APAC':
      return 'APAC';
    case 'GLOBAL':
      return 'Global';
  }
}

export function formatChannelLabel(channel: Channel): string {
  switch (channel) {
    case 'PAID_SOCIAL':
      return 'Paid Social';
    case 'WEB':
      return 'Web & Landing';
    case 'BROADCAST':
      return 'Broadcast TV';
    case 'PRINT':
      return 'Print Media';
    case 'OOH':
      return 'Out-of-Home';
  }
}

export function formatClearanceLabel(state: ClearanceState): string {
  switch (state) {
    case 'CLEARED':
      return 'Cleared for Launch';
    case 'EXPIRING_SOON':
      return 'Expiring Within 5 Days';
    case 'BLOCKED_EXPIRED':
      return 'Rights Window Expired';
    case 'BLOCKED_TERRITORY':
      return 'Territory Not Licensed';
    case 'BLOCKED_CHANNEL':
      return 'Channel Not Licensed';
    case 'BLOCKED_EXCLUSIVITY':
      return 'Competitor Exclusivity Clash';
    case 'UNKNOWN_MISSING_RELEASE':
      return 'Missing Signed Release';
    case 'LICENSE_REVOKED':
      return 'License Revoked';
  }
}

export function formatClearanceShort(state: ClearanceState): string {
  switch (state) {
    case 'CLEARED':
      return 'Cleared';
    case 'EXPIRING_SOON':
      return 'Tight Window';
    case 'BLOCKED_EXPIRED':
      return 'Expired';
    case 'BLOCKED_TERRITORY':
      return 'No Territory';
    case 'BLOCKED_CHANNEL':
      return 'No Channel';
    case 'BLOCKED_EXCLUSIVITY':
      return 'Exclusivity';
    case 'UNKNOWN_MISSING_RELEASE':
      return 'Unsigned Release';
    case 'LICENSE_REVOKED':
      return 'Revoked';
  }
}

export function getClearanceTone(state: ClearanceState): ClearanceTone {
  if (state === 'CLEARED') return 'cleared';
  if (state === 'EXPIRING_SOON') return 'expiring';
  return 'blocked';
}

export function formatViolationKindLabel(kind: RightsViolationKind): string {
  switch (kind) {
    case 'UNKNOWN_MISSING_RELEASE':
      return 'Unsigned Talent or Sync Release';
    case 'LICENSE_REVOKED':
      return 'Revoked Asset License';
    case 'WINDOW_EXPIRED':
      return 'License Expires Before Launch Ends';
    case 'WINDOW_NOT_YET_ACTIVE':
      return 'License Starts After Launch Opens';
    case 'TERRITORY_UNCOVERED':
      return 'Territory Excluded or Unlicensed';
    case 'CHANNEL_UNCOVERED':
      return 'Distribution Channel Unlicensed';
    case 'EXCLUSIVITY_CLASH':
      return 'Competitor Exclusivity Conflict';
  }
}

export function formatAssetKindLabel(kind: AssetKind): string {
  switch (kind) {
    case 'AUDIO_TRACK':
      return 'Music Sync Track';
    case 'VOICEOVER_TALENT':
      return 'Voiceover Talent';
    case 'LIKENESS_TALENT':
      return 'On-Camera Talent';
    case 'CUSTOMER_LOGO':
      return 'Partner / Customer Logo';
    case 'STOCK_FOOTAGE':
      return 'Licensed Footage';
    case 'LEGAL_CLAIM':
      return 'Substantiated Legal Claim';
    case 'PHOTOGRAPHY':
      return 'Editorial Photography';
  }
}

export function formatReleaseStatusLabel(status: ReleaseStatus): string {
  switch (status) {
    case 'SIGNED_VERIFIED':
      return 'Signed & Verified';
    case 'UNSIGNED':
      return 'Unsigned (Blocked)';
    case 'PENDING_LEGAL':
      return 'Pending Legal Review (Blocked)';
    case 'EXPIRED_RELEASE':
      return 'Release Expired (Blocked)';
    case 'REVOKED':
      return 'Release Revoked (Blocked)';
  }
}

export function formatCompetitorCategory(category: CompetitorCategory): string {
  switch (category) {
    case 'AUTOMOTIVE':
      return 'Automotive';
    case 'FINTECH':
      return 'Financial Services';
    case 'CONSUMER_ELECTRONICS':
      return 'Consumer Electronics';
    case 'AI_CLOUD':
      return 'AI & Enterprise Cloud';
    case 'LUXURY_RETAIL':
      return 'Luxury Retail';
    case 'BEVERAGE':
      return 'Beverage';
    case 'TELECOM':
      return 'Telecommunications';
    case 'HEALTHCARE':
      return 'Healthcare';
  }
}

export function formatRiderAmendmentKind(kind: RightsRiderAmendmentKind): string {
  switch (kind) {
    case 'EXTEND_WINDOW':
      return 'Extend License Dates';
    case 'RESTRICT_WINDOW':
      return 'Shorten License Expiry';
    case 'EXCLUDE_TERRITORY_CHANNEL':
      return 'Carve Out Territory / Channel';
    case 'REVOKE_ASSET':
      return 'Revoke Asset Usage';
    case 'ADD_EXCLUSIVITY':
      return 'Add Competitor Exclusivity';
    case 'REQUIRE_RELEASE_REVERIFICATION':
      return 'Require Fresh Signed Release';
    case 'SLIP_LAUNCH_DATE':
      return 'Shift Regional Launch Date';
  }
}
