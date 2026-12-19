/**
 * RightsWindow — Three Realistic Business Campaign Presets & Genesis Replay Chains
 *
 * Pure TypeScript — ZERO Forge or Node-only imports.
 * Every preset ships with exact media budgets, realistic 4D grants/exclusivities,
 * agency rider text, and 4 hash-chained SHA-256 genesis audit events (#1-#4).
 */

import { appendAuditEvent, computeSnapshotStamp } from './ledger';
import { cloneCampaignSnapshot } from './optimizer';
import type {
  AtomicRightsAsset,
  AuditEventRecord,
  CampaignLaunch,
  CampaignSnapshot,
  CompositeDeliverable,
  Id,
  PresetId,
} from './types';

export interface PresetCatalogEntry {
  presetId: PresetId;
  name: string;
  tagline: string;
  totalMediaBudgetUsd: number;
  launchCount: number;
  assetCount: number;
  deliverableCount: number;
  heroDemoHighlight: string;
}

export interface CreatePresetOptions {
  projectKey?: string;
  campaignId?: Id;
  actorAccountId?: string;
  actorDisplayName?: string;
  isExample?: boolean;
}

export interface PresetBundle {
  presetId: PresetId;
  snapshot: CampaignSnapshot;
  genesisEvents: AuditEventRecord[];
}

export const PRESET_CATALOG: readonly PresetCatalogEntry[] = [
  {
    presetId: 'q1-global-launch',
    name: 'Q1 Global Product Launch',
    tagline: '6 regional launches ($4.8M) — EMEA Jan 14 sync cliff ($1.4M) + APAC fail-closed holds',
    totalMediaBudgetUsd: 4_800_000,
    launchCount: 6,
    assetCount: 10,
    deliverableCount: 4,
    heroDemoHighlight:
      'Slip MKT-104 +6d (Jan 10 → Jan 16) to trigger AUD-12 Jan 14 tripwire across 4 EMEA launches ($1.4M) and restore via AUD-19 ($1,200, 1,167× ROI).',
  },
  {
    presetId: 'summer-brand-rebrand',
    name: 'Global Brand Rebrand Rollout',
    tagline: '4 regional launches ($2.1M) — celebrity likeness & editorial exclusivity clashes',
    totalMediaBudgetUsd: 2_100_000,
    launchCount: 4,
    assetCount: 7,
    deliverableCount: 3,
    heroDemoHighlight:
      'Resolve LUXURY_RETAIL & CONSUMER_ELECTRONICS exclusivity clashes with pre-cleared likeness and editorial photography backups.',
  },
  {
    presetId: 'holiday-broadcast',
    name: 'Q4 Broadcast & Paid Social Blitz',
    tagline: '4 regional launches ($3.2M) — broadcast expiry cliffs & partial channel carve-outs',
    totalMediaBudgetUsd: 3_200_000,
    launchCount: 4,
    assetCount: 7,
    deliverableCount: 3,
    heroDemoHighlight:
      'Compare high-cost broadcast sync swaps against surgical partial-channel carve-outs preserving cleared Paid Social spend.',
  },
] as const;

export const Q1_MKT104_AGENCY_RIDER_EMAIL = `From: Hannah Lindqvist <legal.licensing@meridian-sync.example>
To: Global Campaign Ops <campaigns@acme-cloud.example>; Legal Clearance <legal@acme-cloud.example>
Subject: URGENT Amendment Rider #R-2026-014 — AUD-12 Pulse Synth Bed & MKT-104 Germany Schedule

Team,

Per our master sync schedule with Meridian Music Rights, the EMEA Paid Social and Web clearance window for AUD-12 (Pulse Synth Bed) terminates strictly at 23:59:59 UTC on 2026-01-14 across UK, EU, and DACH territories. Due to German broadcast compliance subtitle QA, MKT-104 Germany (DACH) Paid Social and its three synced EMEA follower launches (MKT-103, MKT-105, MKT-106) are tracking a +6 day production slip (moving MKT-104 end date from 2026-01-10 to 2026-01-16), which will cross the Jan 14 EMEA license boundary across $1,400,000 of committed media spend.

Should EMEA launch dates slip past 2026-01-14, Meridian has pre-cleared AUD-19 (Horizon Pulse Global, $1,200 incremental buyout, valid globally through 2026-06-30 across Web, Paid Social, and Broadcast) as a drop-in master sync substitute for AUD-12 with zero territorial exclusions. Please note that AUD-24 (Apex Orchestra Commercial Suite, $4,800) is also available if OOH rights are required later in Q1.

Separately, APAC Legal Ops flagged two open fail-closed holds on MKT-102 APAC Paid Social & Web ($1,500,000): talent release paperwork for localized voiceover VO-04 (Kenji Sato) remains UNSIGNED pending agency countersignature, and customer badge LOGO-07 (Veloce Motors) triggers an active AUTOMOTIVE non-compete in APAC Web and Paid Social under MSA §14.2(b) through 2026-03-31 (pre-cleared replacement LOGO-11 available at $0).`;

const SUMMER_BRD202_AGENCY_RIDER_EMAIL = `From: Claire Beaumont <talent.rights@atelier-talent.example>
To: Brand Rebrand Ops <brand@acme-cloud.example>
Subject: Rider Notice #BR-2026-06 — LIK-05 Luxury Retail Exclusivity & PHO-08 Editorial Window

Brand Team,

Please review two binding riders affecting the Summer Brand Rebrand Rollout: (1) Celebrity likeness LIK-05 carries an active LUXURY_RETAIL exclusivity hold in UK Print, OOH, and Paid Social through 2026-07-15, blocking BRD-202 ($500,000) unless swapped to pre-cleared backup LIK-09 ($2,400). (2) Editorial hero shoot PHO-08 expires 2026-06-21 across DACH Print and Paid Social (leaving only 3 days headroom on BRD-203) and carries a CONSUMER_ELECTRONICS hold in APAC blocking BRD-204 ($400,000).

Pre-cleared studio backup PHO-14 ($950) clears both EU/DACH and APAC without competitor restrictions through 2026-12-31. Please audit these clauses before locking print vendor press dates.`;

const HOLIDAY_HOL301_AGENCY_RIDER_EMAIL = `From: Marcus Sterling <broadcast.clearance@olympus-audio.example>
To: Q4 Media Buying <media@acme-cloud.example>
Subject: Q4 Broadcast Cliff Alert — AUD-31 Network Sync Expiry 2026-11-30 & APAC OOH Exclusion

Media Buying Team,

AUD-31 (Winter Anthem Master Sync) carries a hard 2026-11-30 broadcast expiry across US, UK, and DACH territories and excludes OOH placements globally. Any +3 day slip on US flagship HOL-301 cascades to UK HOL-302, immediately breaching the Nov 30 broadcast cliff across $2,000,000 in US/UK television and social placements.

Pre-cleared full-broadcast substitute AUD-35 ($18,500) covers Global Broadcast, Paid Social, and OOH through 2027-01-31. Alternatively, carving out only the blocked OOH slice on HOL-304 forfeits $80,000 while preserving $470,000 of cleared APAC Paid Social media spend.`;

function sealSnapshot(draft: Omit<CampaignSnapshot, 'stamp'>): CampaignSnapshot {
  return {
    ...draft,
    stamp: computeSnapshotStamp(draft),
  };
}

function buildQ1GlobalLaunch(opts: Required<CreatePresetOptions>): PresetBundle {
  const assets: AtomicRightsAsset[] = [
    {
      id: 'AUD-12',
      code: 'AUD-12',
      name: 'Pulse Synth Bed (Master Sync)',
      kind: 'AUDIO_TRACK',
      roleTag: 'HERO_AUDIO_BED',
      licensor: 'Meridian Music Rights',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'MMR-SYNC-2026-0112',
        signerName: 'Hannah Lindqvist',
        signedAtIso: '2026-01-02T14:00:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
        notes: 'US through Mar 31; EMEA Paid Social & Web capped strictly at Jan 14.',
      },
      grants: [
        {
          id: 'g-aud12-us',
          grantLabel: 'US Broadcast, Web & Paid Social Q1',
          territories: ['US'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-03-31',
        },
        {
          id: 'g-aud12-emea',
          grantLabel: 'EMEA (UK/EU/DACH) Short-Window Launch Sync',
          territories: ['UK', 'EU'],
          channels: ['PAID_SOCIAL', 'WEB'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-01-14',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
      notes: 'Primary campaign audio bed; EMEA rights terminate 2026-01-14T23:59:59.999Z.',
    },
    {
      id: 'AUD-19',
      code: 'AUD-19',
      name: 'Horizon Pulse Global (Pre-Cleared Backup)',
      kind: 'AUDIO_TRACK',
      roleTag: 'HERO_AUDIO_BED',
      licensor: 'Meridian Music Rights',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'MMR-SYNC-2026-0119',
        signerName: 'Hannah Lindqvist',
        signedAtIso: '2026-01-02T15:00:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
        notes: 'Pre-cleared global buyout ready for 1-click swap.',
      },
      grants: [
        {
          id: 'g-aud19-global',
          grantLabel: 'Global Broadcast, Web & Paid Social H1',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-06-30',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 1_200,
      replacesAssetIds: ['AUD-12'],
      isBackupPoolAsset: true,
      notes: 'Lowest-cost verified drop-in substitute for AUD-12 ($1,200).',
    },
    {
      id: 'AUD-24',
      code: 'AUD-24',
      name: 'Apex Orchestra Commercial Suite (Premium Backup)',
      kind: 'AUDIO_TRACK',
      roleTag: 'HERO_AUDIO_BED',
      licensor: 'Apex Sound House',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'ASH-FULL-2026-0024',
        signerName: 'Devon Park',
        signedAtIso: '2026-01-02T16:00:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-aud24-global',
          grantLabel: 'Global All-Media Annual Buyout',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL', 'OOH'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 4_800,
      replacesAssetIds: ['AUD-12'],
      isBackupPoolAsset: true,
      notes: 'Premium full-year backup including OOH rights ($4,800).',
    },
    {
      id: 'VO-01',
      code: 'VO-01',
      name: 'Elena Vance Global English Voiceover',
      kind: 'VOICEOVER_TALENT',
      roleTag: 'GLOBAL_VOICEOVER',
      licensor: 'Vance Talent Guild',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'VTG-REL-2026-001',
        signerName: 'Elena Vance',
        signedAtIso: '2026-01-03T10:30:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-vo01-ex-apac',
          grantLabel: 'Global ex-APAC Commercial VO',
          territories: ['GLOBAL'],
          excludedTerritories: ['APAC'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-04-30',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'VO-04',
      code: 'VO-04',
      name: 'Kenji Sato APAC Localized Voiceover',
      kind: 'VOICEOVER_TALENT',
      roleTag: 'APAC_VOICEOVER',
      licensor: 'Tokyo Voice Partners',
      releaseStatus: 'UNSIGNED',
      grants: [
        {
          id: 'g-vo04-apac',
          grantLabel: 'APAC Digital & Paid Social (Pending Countersignature)',
          territories: ['APAC'],
          channels: ['WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-04-30',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
      notes: 'Release form awaiting talent agency countersignature (fail-closed).',
    },
    {
      id: 'LOGO-07',
      code: 'LOGO-07',
      name: 'Veloce Motors Enterprise Customer Badge',
      kind: 'CUSTOMER_LOGO',
      roleTag: 'CUSTOMER_LOGO',
      licensor: 'Veloce Motors Brand Legal',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'VM-COBRAND-2026-07',
        signerName: 'Marco Bellini',
        signedAtIso: '2026-01-03T12:00:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-logo07-global',
          grantLabel: 'Global Digital & Print Co-Marketing Badge',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-06-30',
        },
      ],
      exclusivityRestrictions: [
        {
          id: 'excl-logo07-apac-auto',
          category: 'AUTOMOTIVE',
          competitorName: 'Veloce Motors Co-Marketing Non-Compete',
          territories: ['APAC'],
          channels: ['WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-03-31',
          clauseReference: 'MSA §14.2(b) APAC Automotive Exclusivity',
        },
      ],
      replacementCostUsd: 0,
    },
    {
      id: 'LOGO-11',
      code: 'LOGO-11',
      name: 'Certified Enterprise Partner Mark (Pre-Cleared)',
      kind: 'CUSTOMER_LOGO',
      roleTag: 'CUSTOMER_LOGO',
      licensor: 'Internal Brand Registry',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'IBR-STD-2026-11',
        signerName: 'Brand Legal Desk',
        signedAtIso: '2026-01-01T09:00:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-logo11-global',
          grantLabel: 'Global Unrestricted Brand Mark',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
      replacesAssetIds: ['LOGO-07'],
      isBackupPoolAsset: true,
      notes: 'Zero-cost pre-cleared generic enterprise partner mark.',
    },
    {
      id: 'STK-03',
      code: 'STK-03',
      name: 'Aerial Data-Center & Cityscape B-Roll Pack',
      kind: 'STOCK_FOOTAGE',
      roleTag: 'HERO_BROLL',
      licensor: 'FrameVault Global',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'FV-ENT-2026-0303',
        signerName: 'FrameVault Licensing',
        signedAtIso: '2026-01-03T11:00:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-stk03-global',
          grantLabel: 'Global Broadcast & Digital Stock License',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-06-30',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'CLM-01',
      code: 'CLM-01',
      name: 'Verified 99.99% Uptime & Benchmark Legal Claim',
      kind: 'LEGAL_CLAIM',
      roleTag: 'LEGAL_DISCLAIMER',
      licensor: 'Corporate Substantiation Legal',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'CSL-CLAIM-2026-01',
        signerName: 'Priya Nair, VP Legal',
        signedAtIso: '2026-01-03T11:15:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-clm01-global',
          grantLabel: 'Global Substantiated Claim Clearance',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-06-30',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'PHO-02',
      code: 'PHO-02',
      name: 'Executive Product Hardware Key Visual',
      kind: 'PHOTOGRAPHY',
      roleTag: 'KEY_VISUAL',
      licensor: 'Studio Nord Photography',
      releaseStatus: 'SIGNED_VERIFIED',
      releaseAttestation: {
        releaseReference: 'SNP-BUYOUT-2026-02',
        signerName: 'Lukas Weber',
        signedAtIso: '2026-01-03T11:45:00.000Z',
        recordedByAccountId: opts.actorAccountId,
        recordedByDisplayName: opts.actorDisplayName,
      },
      grants: [
        {
          id: 'g-pho02-global',
          grantLabel: 'Global Broadcast, Digital, Print & OOH Photography',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-01-01',
          validUntilIso: '2026-06-30',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
  ];

  const deliverables: CompositeDeliverable[] = [
    {
      id: 'VID-HERO-GLOBAL',
      code: 'VID-HERO-GLOBAL',
      name: '90s Global Hero Launch Film',
      kind: 'HERO_VIDEO',
      assetIds: ['AUD-12', 'VO-01', 'STK-03', 'CLM-01'],
      durationSeconds: 90,
    },
    {
      id: 'VID-EMEA-CUTDOWN',
      code: 'VID-EMEA-CUTDOWN',
      name: '30s EMEA Paid Social Cutdown',
      kind: 'SOCIAL_CUTDOWN',
      assetIds: ['AUD-12', 'VO-01', 'STK-03', 'CLM-01'],
      durationSeconds: 30,
    },
    {
      id: 'KIT-APAC-SOCIAL',
      code: 'KIT-APAC-SOCIAL',
      name: 'APAC Localized Social & Web Kit',
      kind: 'SOCIAL_CUTDOWN',
      assetIds: ['VO-04', 'LOGO-07', 'PHO-02', 'CLM-01'],
      durationSeconds: 30,
    },
    {
      id: 'DECK-EXEC-LAUNCH',
      code: 'DECK-EXEC-LAUNCH',
      name: 'Executive Web & Sales Launch Deck',
      kind: 'LAUNCH_DECK',
      assetIds: ['PHO-02', 'CLM-01'],
    },
  ];

  const launches: CampaignLaunch[] = [
    {
      id: 'MKT-101',
      launchCode: 'MKT-101',
      name: 'US Hero Broadcast & Web',
      regionLabel: 'United States (US)',
      jiraIssueKey: 'MKT-101',
      jiraSummary: '[RightsWindow Example] MKT-101 US Hero Broadcast & Web ($1.9M)',
      territories: ['US'],
      channels: ['BROADCAST', 'WEB'],
      windowStartIso: '2026-01-06',
      windowEndIso: '2026-01-24',
      mediaBudgetUsd: 1_900_000,
      sliceBudgets: [
        { territory: 'US', channel: 'BROADCAST', mediaBudgetUsd: 1_300_000 },
        { territory: 'US', channel: 'WEB', mediaBudgetUsd: 600_000 },
      ],
      deliverableIds: ['VID-HERO-GLOBAL', 'DECK-EXEC-LAUNCH'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Maya Patel',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'MKT-102',
      launchCode: 'MKT-102',
      name: 'APAC Paid Social & Web',
      regionLabel: 'Asia-Pacific (APAC)',
      jiraIssueKey: 'MKT-102',
      jiraSummary: '[RightsWindow Example] MKT-102 APAC Paid Social & Web ($1.5M)',
      territories: ['APAC'],
      channels: ['WEB', 'PAID_SOCIAL'],
      windowStartIso: '2026-01-08',
      windowEndIso: '2026-01-22',
      mediaBudgetUsd: 1_500_000,
      sliceBudgets: [
        { territory: 'APAC', channel: 'PAID_SOCIAL', mediaBudgetUsd: 950_000 },
        { territory: 'APAC', channel: 'WEB', mediaBudgetUsd: 550_000 },
      ],
      deliverableIds: ['KIT-APAC-SOCIAL', 'DECK-EXEC-LAUNCH'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AUTOMOTIVE'],
      ownerDisplayName: 'Kenji Takahashi',
      statusHint: 'PAUSED',
    },
    {
      id: 'MKT-103',
      launchCode: 'MKT-103',
      name: 'UK Paid Social & Web',
      regionLabel: 'United Kingdom (UK)',
      jiraIssueKey: 'MKT-103',
      jiraSummary: '[RightsWindow Example] MKT-103 UK Paid Social & Web ($450K)',
      territories: ['UK'],
      channels: ['PAID_SOCIAL', 'WEB'],
      windowStartIso: '2026-01-05',
      windowEndIso: '2026-01-12',
      mediaBudgetUsd: 450_000,
      sliceBudgets: [
        { territory: 'UK', channel: 'PAID_SOCIAL', mediaBudgetUsd: 300_000 },
        { territory: 'UK', channel: 'WEB', mediaBudgetUsd: 150_000 },
      ],
      deliverableIds: ['VID-EMEA-CUTDOWN'],
      dependsOnLaunchIds: ['MKT-104'],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Oliver Grant',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'MKT-104',
      launchCode: 'MKT-104',
      name: 'Germany (DACH) Paid Social',
      regionLabel: 'DACH (DE / AT / CH)',
      jiraIssueKey: 'MKT-104',
      jiraSummary: '[RightsWindow Example] MKT-104 Germany (DACH) Paid Social ($400K)',
      territories: ['DACH'],
      channels: ['PAID_SOCIAL'],
      windowStartIso: '2026-01-05',
      windowEndIso: '2026-01-10',
      mediaBudgetUsd: 400_000,
      sliceBudgets: [{ territory: 'DACH', channel: 'PAID_SOCIAL', mediaBudgetUsd: 400_000 }],
      deliverableIds: ['VID-EMEA-CUTDOWN'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      seededAgencyRiderText: Q1_MKT104_AGENCY_RIDER_EMAIL,
      ownerDisplayName: 'Sophie Richter',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'MKT-105',
      launchCode: 'MKT-105',
      name: 'France & Benelux Paid Social',
      regionLabel: 'Western Europe (EU)',
      jiraIssueKey: 'MKT-105',
      jiraSummary: '[RightsWindow Example] MKT-105 France & Benelux Paid Social ($300K)',
      territories: ['EU'],
      channels: ['PAID_SOCIAL'],
      windowStartIso: '2026-01-07',
      windowEndIso: '2026-01-12',
      mediaBudgetUsd: 300_000,
      sliceBudgets: [{ territory: 'EU', channel: 'PAID_SOCIAL', mediaBudgetUsd: 300_000 }],
      deliverableIds: ['VID-EMEA-CUTDOWN'],
      dependsOnLaunchIds: ['MKT-104'],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Camille Laurent',
      statusHint: 'PLANNED',
    },
    {
      id: 'MKT-106',
      launchCode: 'MKT-106',
      name: 'Pan-EU Retargeting & Web',
      regionLabel: 'Pan-EU Digital (EU)',
      jiraIssueKey: 'MKT-106',
      jiraSummary: '[RightsWindow Example] MKT-106 Pan-EU Retargeting & Web ($250K)',
      territories: ['EU'],
      channels: ['PAID_SOCIAL', 'WEB'],
      windowStartIso: '2026-01-08',
      windowEndIso: '2026-01-13',
      mediaBudgetUsd: 250_000,
      sliceBudgets: [
        { territory: 'EU', channel: 'PAID_SOCIAL', mediaBudgetUsd: 150_000 },
        { territory: 'EU', channel: 'WEB', mediaBudgetUsd: 100_000 },
      ],
      deliverableIds: ['VID-EMEA-CUTDOWN', 'DECK-EXEC-LAUNCH'],
      dependsOnLaunchIds: ['MKT-104'],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Lukas Lindner',
      statusHint: 'PLANNED',
    },
  ];

  // Build 4 progressive historical snapshots for deterministic Time-Travel Replay (#1 -> #4)
  const finalHead = sealSnapshot({
    campaignId: opts.campaignId,
    name: 'Q1 Global Product Launch',
    description:
      'Multi-region Q1 product launch across US, APAC, UK, DACH, and Pan-EU ($4.8M media spend) governed by 4D rights clearance.',
    presetId: 'q1-global-launch',
    projectKey: opts.projectKey,
    isExample: opts.isExample,
    revision: 4,
    referenceDateIso: '2026-01-05',
    brandCategories: ['AI_CLOUD'],
    assets,
    deliverables,
    launches,
    updatedAtIso: '2026-01-05T10:30:00.000Z',
    updatedByAccountId: opts.actorAccountId,
  });

  // Rev 1: Seeded initial campaign with VO-01 & STK-03 still PENDING_LEGAL and only US + DACH scheduled
  const rev1Draft = cloneCampaignSnapshot(finalHead);
  rev1Draft.revision = 1;
  rev1Draft.updatedAtIso = '2026-01-02T09:00:00.000Z';
  rev1Draft.launches = rev1Draft.launches.filter((l) => ['MKT-101', 'MKT-104'].includes(l.id));
  for (const a of rev1Draft.assets) {
    if (a.id === 'VO-01' || a.id === 'STK-03') {
      a.releaseStatus = 'PENDING_LEGAL';
    }
  }
  const snap1 = sealSnapshot(rev1Draft);

  // Rev 2: Legal verified VO-01 & STK-03 releases
  const rev2Draft = cloneCampaignSnapshot(snap1);
  rev2Draft.revision = 2;
  rev2Draft.updatedAtIso = '2026-01-03T11:30:00.000Z';
  for (const a of rev2Draft.assets) {
    if (a.id === 'VO-01' || a.id === 'STK-03') {
      a.releaseStatus = 'SIGNED_VERIFIED';
    }
  }
  const snap2 = sealSnapshot(rev2Draft);

  // Rev 3: Bound EMEA follower waves MKT-103, MKT-105, MKT-106
  const rev3Draft = cloneCampaignSnapshot(finalHead);
  rev3Draft.revision = 3;
  rev3Draft.updatedAtIso = '2026-01-04T15:00:00.000Z';
  rev3Draft.launches = rev3Draft.launches.filter((l) => l.id !== 'MKT-102');
  const snap3 = sealSnapshot(rev3Draft);

  const genesisEvents: AuditEventRecord[] = [];
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap1.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'CAMPAIGN_SEEDED',
      summary:
        'Seeded Q1 Global Product Launch ($4.8M plan) with 10 atomic rights assets and 4 composite deliverables.',
      snapshotRevision: 1,
      deltas: [
        { entityKind: 'CAMPAIGN', entityId: opts.campaignId, field: 'presetId', after: 'q1-global-launch' },
      ],
      snapshotAfter: snap1,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap2.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'RELEASE_VERIFIED',
      summary: 'Legal verified signed talent & stock releases for VO-01 (Elena Vance) and STK-03.',
      snapshotRevision: 2,
      deltas: [
        { entityKind: 'ASSET', entityId: 'VO-01', field: 'releaseStatus', before: 'PENDING_LEGAL', after: 'SIGNED_VERIFIED' },
        { entityKind: 'ASSET', entityId: 'STK-03', field: 'releaseStatus', before: 'PENDING_LEGAL', after: 'SIGNED_VERIFIED' },
      ],
      snapshotAfter: snap2,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap3.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'LAUNCH_BOUND',
      summary:
        'Bound synced EMEA follower launches MKT-103, MKT-105, and MKT-106 to MKT-104 (AUD-12 EMEA expiry Jan 14 flagged EXPIRING_SOON).',
      snapshotRevision: 3,
      deltas: [
        { entityKind: 'LAUNCH', entityId: 'MKT-103', field: 'dependsOnLaunchIds', after: 'MKT-104' },
        { entityKind: 'LAUNCH', entityId: 'MKT-105', field: 'dependsOnLaunchIds', after: 'MKT-104' },
        { entityKind: 'LAUNCH', entityId: 'MKT-106', field: 'dependsOnLaunchIds', after: 'MKT-104' },
      ],
      snapshotAfter: snap3,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: finalHead.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'RIDER_AUDITED',
      summary:
        'Bound MKT-102 APAC ($1.5M, fail-closed on unsigned VO-04 + LOGO-07 AUTOMOTIVE exclusivity) and logged Meridian rider #R-2026-014 on MKT-104.',
      snapshotRevision: 4,
      deltas: [
        { entityKind: 'LAUNCH', entityId: 'MKT-102', field: 'clearanceState', after: 'UNKNOWN_MISSING_RELEASE' },
        { entityKind: 'LAUNCH', entityId: 'MKT-104', field: 'seededAgencyRiderText', after: 'Rider #R-2026-014' },
      ],
      snapshotAfter: finalHead,
    }),
  );

  return {
    presetId: 'q1-global-launch',
    snapshot: finalHead,
    genesisEvents,
  };
}

function buildSummerBrandRebrand(opts: Required<CreatePresetOptions>): PresetBundle {
  const assets: AtomicRightsAsset[] = [
    {
      id: 'LIK-05',
      code: 'LIK-05',
      name: 'Soraia Mendes Celebrity Likeness',
      kind: 'LIKENESS_TALENT',
      roleTag: 'BRAND_AMBASSADOR',
      licensor: 'Atelier Talent Agency',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-lik05-global',
          grantLabel: 'Global Rebrand Campaign Likeness',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-06-01',
          validUntilIso: '2026-08-31',
        },
      ],
      exclusivityRestrictions: [
        {
          id: 'excl-lik05-uk-lux',
          category: 'LUXURY_RETAIL',
          competitorName: 'Maison Lumiere UK Exclusivity',
          territories: ['UK'],
          channels: ['PRINT', 'OOH', 'PAID_SOCIAL'],
          validFromIso: '2026-05-01',
          validUntilIso: '2026-07-15',
          clauseReference: 'Talent Rider §8.1 UK Luxury Hold',
        },
      ],
      replacementCostUsd: 0,
    },
    {
      id: 'LIK-09',
      code: 'LIK-09',
      name: 'Pre-Cleared Studio Ensemble Likeness',
      kind: 'LIKENESS_TALENT',
      roleTag: 'BRAND_AMBASSADOR',
      licensor: 'NorthStar Casting',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-lik09-global',
          grantLabel: 'Global All-Channel Buyout',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT', 'OOH', 'BROADCAST'],
          validFromIso: '2026-05-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 2_400,
      replacesAssetIds: ['LIK-05'],
      isBackupPoolAsset: true,
    },
    {
      id: 'PHO-08',
      code: 'PHO-08',
      name: 'Milan Architectural Editorial Shoot',
      kind: 'PHOTOGRAPHY',
      roleTag: 'EDITORIAL_HERO',
      licensor: 'Studio Milano',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-pho08-us-uk-apac',
          grantLabel: 'US/UK/APAC Rebrand Editorial',
          territories: ['US', 'UK', 'APAC'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-06-01',
          validUntilIso: '2026-09-30',
        },
        {
          id: 'g-pho08-eu',
          grantLabel: 'EU/DACH Short Editorial License',
          territories: ['EU'],
          channels: ['PAID_SOCIAL', 'PRINT'],
          validFromIso: '2026-06-01',
          validUntilIso: '2026-06-21',
        },
      ],
      exclusivityRestrictions: [
        {
          id: 'excl-pho08-apac-ce',
          category: 'CONSUMER_ELECTRONICS',
          competitorName: 'KuroTech APAC Hardware Non-Compete',
          territories: ['APAC'],
          channels: ['WEB', 'PAID_SOCIAL'],
          validFromIso: '2026-06-01',
          validUntilIso: '2026-08-31',
          clauseReference: 'Editorial Rider §4.3 APAC Consumer Electronics',
        },
      ],
      replacementCostUsd: 0,
    },
    {
      id: 'PHO-14',
      code: 'PHO-14',
      name: 'Minimalist Glass Pavilion Backup Shoot',
      kind: 'PHOTOGRAPHY',
      roleTag: 'EDITORIAL_HERO',
      licensor: 'Brand Studio Archive',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-pho14-global',
          grantLabel: 'Global Perpetual Editorial Buyout',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-05-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 950,
      replacesAssetIds: ['PHO-08'],
      isBackupPoolAsset: true,
    },
    {
      id: 'PHO-19',
      code: 'PHO-19',
      name: 'Bespoke Fine-Art Commission (Premium Backup)',
      kind: 'PHOTOGRAPHY',
      roleTag: 'EDITORIAL_HERO',
      licensor: 'Galerie Lumina',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-pho19-global',
          grantLabel: 'Global Premium Buyout',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT', 'OOH'],
          validFromIso: '2026-05-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 3_600,
      replacesAssetIds: ['PHO-08'],
      isBackupPoolAsset: true,
    },
    {
      id: 'CLM-21',
      code: 'CLM-21',
      name: 'Rebrand Sustainability & Trademark Disclosure',
      kind: 'LEGAL_CLAIM',
      roleTag: 'BRAND_LEGAL',
      licensor: 'Corporate Brand Legal',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-clm21-global',
          grantLabel: 'Global Brand Claim',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'PRINT', 'OOH', 'BROADCAST'],
          validFromIso: '2026-05-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'AUD-22',
      code: 'AUD-22',
      name: 'Summer Sonic Mnemonic Ident',
      kind: 'AUDIO_TRACK',
      roleTag: 'SONIC_LOGO',
      licensor: 'Internal Audio Studio',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-aud22-global',
          grantLabel: 'Global Sonic Brand Buyout',
          territories: ['GLOBAL'],
          channels: ['WEB', 'PAID_SOCIAL', 'BROADCAST', 'OOH', 'PRINT'],
          validFromIso: '2026-05-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
  ];

  const deliverables: CompositeDeliverable[] = [
    {
      id: 'KV-REBRAND-FLAGSHIP',
      code: 'KV-REBRAND-FLAGSHIP',
      name: 'Global Flagship OOH & Print Key Visual',
      kind: 'PRINT_KEY_VISUAL',
      assetIds: ['LIK-05', 'PHO-08', 'CLM-21'],
    },
    {
      id: 'KIT-EU-SOCIAL-PRINT',
      code: 'KIT-EU-SOCIAL-PRINT',
      name: 'EU/DACH Editorial Social & Print Kit',
      kind: 'SOCIAL_CUTDOWN',
      assetIds: ['PHO-08', 'AUD-22', 'CLM-21'],
    },
    {
      id: 'LP-APAC-SHOWCASE',
      code: 'LP-APAC-SHOWCASE',
      name: 'APAC Digital Rebrand Showcase',
      kind: 'LANDING_PAGE',
      assetIds: ['PHO-08', 'AUD-22', 'CLM-21'],
    },
  ];

  const launches: CampaignLaunch[] = [
    {
      id: 'BRD-201',
      launchCode: 'BRD-201',
      name: 'US Flagship Rebrand OOH & Web',
      regionLabel: 'United States (US)',
      jiraIssueKey: 'BRD-201',
      jiraSummary: '[RightsWindow Example] BRD-201 US Flagship Rebrand ($750K)',
      territories: ['US'],
      channels: ['WEB', 'OOH', 'PRINT'],
      windowStartIso: '2026-06-05',
      windowEndIso: '2026-06-25',
      mediaBudgetUsd: 750_000,
      deliverableIds: ['KV-REBRAND-FLAGSHIP'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Hannah Brooks',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'BRD-202',
      launchCode: 'BRD-202',
      name: 'UK Editorial Luxury Retail Rollout',
      regionLabel: 'United Kingdom (UK)',
      jiraIssueKey: 'BRD-202',
      jiraSummary: '[RightsWindow Example] BRD-202 UK Editorial Retail ($500K)',
      territories: ['UK'],
      channels: ['PRINT', 'OOH', 'PAID_SOCIAL'],
      windowStartIso: '2026-06-08',
      windowEndIso: '2026-06-22',
      mediaBudgetUsd: 500_000,
      deliverableIds: ['KV-REBRAND-FLAGSHIP'],
      dependsOnLaunchIds: [],
      competitorCategories: ['LUXURY_RETAIL'],
      seededAgencyRiderText: SUMMER_BRD202_AGENCY_RIDER_EMAIL,
      ownerDisplayName: 'Liam Sterling',
      statusHint: 'PAUSED',
    },
    {
      id: 'BRD-203',
      launchCode: 'BRD-203',
      name: 'DACH Editorial Social & Print',
      regionLabel: 'DACH (DE / AT / CH)',
      jiraIssueKey: 'BRD-203',
      jiraSummary: '[RightsWindow Example] BRD-203 DACH Social & Print ($450K)',
      territories: ['DACH'],
      channels: ['PAID_SOCIAL', 'PRINT'],
      windowStartIso: '2026-06-06',
      windowEndIso: '2026-06-18',
      mediaBudgetUsd: 450_000,
      deliverableIds: ['KIT-EU-SOCIAL-PRINT'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Jonas Keller',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'BRD-204',
      launchCode: 'BRD-204',
      name: 'APAC Consumer Electronics Showcase',
      regionLabel: 'Asia-Pacific (APAC)',
      jiraIssueKey: 'BRD-204',
      jiraSummary: '[RightsWindow Example] BRD-204 APAC Showcase ($400K)',
      territories: ['APAC'],
      channels: ['WEB', 'PAID_SOCIAL'],
      windowStartIso: '2026-06-10',
      windowEndIso: '2026-06-24',
      mediaBudgetUsd: 400_000,
      deliverableIds: ['LP-APAC-SHOWCASE'],
      dependsOnLaunchIds: ['BRD-203'],
      competitorCategories: ['CONSUMER_ELECTRONICS'],
      ownerDisplayName: 'Aiko Watanabe',
      statusHint: 'PAUSED',
    },
  ];

  const finalHead = sealSnapshot({
    campaignId: opts.campaignId,
    name: 'Global Brand Rebrand Rollout',
    description:
      'Multi-territory summer brand refresh ($2.1M) featuring celebrity likeness and editorial photography exclusivity management.',
    presetId: 'summer-brand-rebrand',
    projectKey: opts.projectKey,
    isExample: opts.isExample,
    revision: 4,
    referenceDateIso: '2026-06-01',
    brandCategories: ['AI_CLOUD'],
    assets,
    deliverables,
    launches,
    updatedAtIso: '2026-06-01T10:00:00.000Z',
    updatedByAccountId: opts.actorAccountId,
  });

  const s1Draft = cloneCampaignSnapshot(finalHead);
  s1Draft.revision = 1;
  s1Draft.updatedAtIso = '2026-05-28T09:00:00.000Z';
  s1Draft.launches = s1Draft.launches.filter((l) => l.id === 'BRD-201');
  const snap1 = sealSnapshot(s1Draft);

  const s2Draft = cloneCampaignSnapshot(finalHead);
  s2Draft.revision = 2;
  s2Draft.updatedAtIso = '2026-05-29T14:00:00.000Z';
  s2Draft.launches = s2Draft.launches.filter((l) => ['BRD-201', 'BRD-203'].includes(l.id));
  const snap2 = sealSnapshot(s2Draft);

  const s3Draft = cloneCampaignSnapshot(finalHead);
  s3Draft.revision = 3;
  s3Draft.updatedAtIso = '2026-05-30T16:00:00.000Z';
  s3Draft.launches = s3Draft.launches.filter((l) => l.id !== 'BRD-204');
  const snap3 = sealSnapshot(s3Draft);

  const genesisEvents: AuditEventRecord[] = [];
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap1.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'CAMPAIGN_SEEDED',
      summary: 'Seeded Global Brand Rebrand Rollout ($2.1M) with celebrity likeness and editorial asset registry.',
      snapshotRevision: 1,
      deltas: [{ entityKind: 'CAMPAIGN', entityId: opts.campaignId, field: 'presetId', after: 'summer-brand-rebrand' }],
      snapshotAfter: snap1,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap2.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'LAUNCH_BOUND',
      summary: 'Bound BRD-203 DACH Social & Print ($450K) — flagged EXPIRING_SOON (3d headroom on PHO-08).',
      snapshotRevision: 2,
      deltas: [{ entityKind: 'LAUNCH', entityId: 'BRD-203', field: 'clearanceState', after: 'EXPIRING_SOON' }],
      snapshotAfter: snap2,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap3.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'RIDER_AUDITED',
      summary: 'Logged Atelier Talent rider #BR-2026-06 flagging LIK-05 LUXURY_RETAIL exclusivity clash on BRD-202.',
      snapshotRevision: 3,
      deltas: [{ entityKind: 'LAUNCH', entityId: 'BRD-202', field: 'clearanceState', after: 'BLOCKED_EXCLUSIVITY' }],
      snapshotAfter: snap3,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: finalHead.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'LAUNCH_BOUND',
      summary: 'Bound BRD-204 APAC Showcase ($400K) — blocked by PHO-08 CONSUMER_ELECTRONICS exclusivity.',
      snapshotRevision: 4,
      deltas: [{ entityKind: 'LAUNCH', entityId: 'BRD-204', field: 'clearanceState', after: 'BLOCKED_EXCLUSIVITY' }],
      snapshotAfter: finalHead,
    }),
  );

  return {
    presetId: 'summer-brand-rebrand',
    snapshot: finalHead,
    genesisEvents,
  };
}

function buildHolidayBroadcast(opts: Required<CreatePresetOptions>): PresetBundle {
  const assets: AtomicRightsAsset[] = [
    {
      id: 'AUD-31',
      code: 'AUD-31',
      name: 'Winter Anthem Network Broadcast Sync',
      kind: 'AUDIO_TRACK',
      roleTag: 'HOLIDAY_SYNC',
      licensor: 'Olympus Audio Group',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-aud31-broadcast',
          grantLabel: 'US/UK/EU Holiday Broadcast Cliff (Nov 30)',
          territories: ['US', 'UK', 'EU'],
          channels: ['BROADCAST'],
          validFromIso: '2026-11-01',
          validUntilIso: '2026-11-30',
        },
        {
          id: 'g-aud31-social',
          grantLabel: 'Global Holiday Paid Social',
          territories: ['GLOBAL'],
          channels: ['PAID_SOCIAL', 'WEB'],
          validFromIso: '2026-11-01',
          validUntilIso: '2026-12-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'AUD-35',
      code: 'AUD-35',
      name: 'Solstice Symphony Global Broadcast & OOH Buyout',
      kind: 'AUDIO_TRACK',
      roleTag: 'HOLIDAY_SYNC',
      licensor: 'Olympus Audio Group',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-aud35-global',
          grantLabel: 'Global Broadcast, Paid Social & OOH Holiday Buyout',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH'],
          validFromIso: '2026-11-01',
          validUntilIso: '2027-01-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 18_500,
      replacesAssetIds: ['AUD-31'],
      isBackupPoolAsset: true,
    },
    {
      id: 'AUD-39',
      code: 'AUD-39',
      name: 'Royal Philharmonic Holiday Exclusive (Ultra-Premium)',
      kind: 'AUDIO_TRACK',
      roleTag: 'HOLIDAY_SYNC',
      licensor: 'Imperial Classics',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-aud39-global',
          grantLabel: 'Global All-Media Holiday Buyout',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH', 'PRINT'],
          validFromIso: '2026-11-01',
          validUntilIso: '2027-02-28',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 95_000,
      replacesAssetIds: ['AUD-31'],
      isBackupPoolAsset: true,
    },
    {
      id: 'VO-31',
      code: 'VO-31',
      name: 'Holiday Warm Narration Master',
      kind: 'VOICEOVER_TALENT',
      roleTag: 'HOLIDAY_VO',
      licensor: 'Prime Voice Collective',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-vo31-global',
          grantLabel: 'Global Holiday Broadcast & Digital VO',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH'],
          validFromIso: '2026-11-01',
          validUntilIso: '2027-01-15',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'STK-31',
      code: 'STK-31',
      name: 'Winter Alpine & City Lights 4K Footage',
      kind: 'STOCK_FOOTAGE',
      roleTag: 'HOLIDAY_FOOTAGE',
      licensor: 'FrameVault Global',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-stk31-global',
          grantLabel: 'Global Holiday Footage License',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH'],
          validFromIso: '2026-11-01',
          validUntilIso: '2027-01-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'CLM-31',
      code: 'CLM-31',
      name: 'Q4 Promotional Offer Terms & Disclaimers',
      kind: 'LEGAL_CLAIM',
      roleTag: 'PROMO_LEGAL',
      licensor: 'Retail Compliance Legal',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-clm31-global',
          grantLabel: 'Global Holiday Legal Claim',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH', 'PRINT'],
          validFromIso: '2026-11-01',
          validUntilIso: '2027-01-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
    {
      id: 'PHO-31',
      code: 'PHO-31',
      name: 'Holiday Retail OOH & Social Banner Suite',
      kind: 'PHOTOGRAPHY',
      roleTag: 'HOLIDAY_VISUAL',
      licensor: 'Studio Nord Photography',
      releaseStatus: 'SIGNED_VERIFIED',
      grants: [
        {
          id: 'g-pho31-global',
          grantLabel: 'Global Holiday Visuals',
          territories: ['GLOBAL'],
          channels: ['BROADCAST', 'PAID_SOCIAL', 'WEB', 'OOH', 'PRINT'],
          validFromIso: '2026-11-01',
          validUntilIso: '2027-01-31',
        },
      ],
      exclusivityRestrictions: [],
      replacementCostUsd: 0,
    },
  ];

  // Includes nested composite deliverable DAG: SPOT-HOLIDAY-MASTER -> CUT-HOLIDAY-SOCIAL
  const deliverables: CompositeDeliverable[] = [
    {
      id: 'CUT-HOLIDAY-SOCIAL',
      code: 'CUT-HOLIDAY-SOCIAL',
      name: '15s Holiday Paid Social & OOH Cutdown',
      kind: 'SOCIAL_CUTDOWN',
      assetIds: ['AUD-31', 'PHO-31', 'CLM-31'],
      durationSeconds: 15,
    },
    {
      id: 'SPOT-HOLIDAY-MASTER',
      code: 'SPOT-HOLIDAY-MASTER',
      name: '60s Network Broadcast Holiday Master Spot',
      kind: 'BROADCAST_SPOT',
      assetIds: ['VO-31', 'STK-31'],
      childDeliverableIds: ['CUT-HOLIDAY-SOCIAL'],
      durationSeconds: 60,
    },
    {
      id: 'KIT-APAC-HOLIDAY',
      code: 'KIT-APAC-HOLIDAY',
      name: 'APAC Holiday Digital & Transit OOH Kit',
      kind: 'PRINT_KEY_VISUAL',
      assetIds: ['AUD-31', 'PHO-31', 'CLM-31'],
    },
  ];

  const launches: CampaignLaunch[] = [
    {
      id: 'HOL-301',
      launchCode: 'HOL-301',
      name: 'US National Broadcast & Social',
      regionLabel: 'United States (US)',
      jiraIssueKey: 'HOL-301',
      jiraSummary: '[RightsWindow Example] HOL-301 US Broadcast & Social ($1.2M)',
      territories: ['US'],
      channels: ['BROADCAST', 'PAID_SOCIAL'],
      windowStartIso: '2026-11-10',
      windowEndIso: '2026-11-28',
      mediaBudgetUsd: 1_200_000,
      sliceBudgets: [
        { territory: 'US', channel: 'BROADCAST', mediaBudgetUsd: 900_000 },
        { territory: 'US', channel: 'PAID_SOCIAL', mediaBudgetUsd: 300_000 },
      ],
      deliverableIds: ['SPOT-HOLIDAY-MASTER'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      seededAgencyRiderText: HOLIDAY_HOL301_AGENCY_RIDER_EMAIL,
      ownerDisplayName: 'Rachel Kim',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'HOL-302',
      launchCode: 'HOL-302',
      name: 'UK Holiday TV & Paid Social',
      regionLabel: 'United Kingdom (UK)',
      jiraIssueKey: 'HOL-302',
      jiraSummary: '[RightsWindow Example] HOL-302 UK Holiday TV & Social ($800K)',
      territories: ['UK'],
      channels: ['BROADCAST', 'PAID_SOCIAL'],
      windowStartIso: '2026-11-12',
      windowEndIso: '2026-11-29',
      mediaBudgetUsd: 800_000,
      sliceBudgets: [
        { territory: 'UK', channel: 'BROADCAST', mediaBudgetUsd: 600_000 },
        { territory: 'UK', channel: 'PAID_SOCIAL', mediaBudgetUsd: 200_000 },
      ],
      deliverableIds: ['SPOT-HOLIDAY-MASTER'],
      dependsOnLaunchIds: ['HOL-301'],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Arthur Pendelton',
      statusHint: 'IN_REVIEW',
    },
    {
      id: 'HOL-303',
      launchCode: 'HOL-303',
      name: 'DACH Holiday Broadcast & Social',
      regionLabel: 'DACH (DE / AT / CH)',
      jiraIssueKey: 'HOL-303',
      jiraSummary: '[RightsWindow Example] HOL-303 DACH Broadcast & Social ($650K)',
      territories: ['DACH'],
      channels: ['BROADCAST', 'PAID_SOCIAL'],
      windowStartIso: '2026-11-15',
      windowEndIso: '2026-12-05',
      mediaBudgetUsd: 650_000,
      sliceBudgets: [
        { territory: 'DACH', channel: 'BROADCAST', mediaBudgetUsd: 150_000 },
        { territory: 'DACH', channel: 'PAID_SOCIAL', mediaBudgetUsd: 500_000 },
      ],
      deliverableIds: ['SPOT-HOLIDAY-MASTER'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Elena Fischer',
      statusHint: 'PAUSED',
    },
    {
      id: 'HOL-304',
      launchCode: 'HOL-304',
      name: 'APAC Holiday Social & Transit OOH',
      regionLabel: 'Asia-Pacific (APAC)',
      jiraIssueKey: 'HOL-304',
      jiraSummary: '[RightsWindow Example] HOL-304 APAC Social & OOH ($550K)',
      territories: ['APAC'],
      channels: ['PAID_SOCIAL', 'OOH'],
      windowStartIso: '2026-11-14',
      windowEndIso: '2026-12-04',
      mediaBudgetUsd: 550_000,
      sliceBudgets: [
        { territory: 'APAC', channel: 'PAID_SOCIAL', mediaBudgetUsd: 470_000 },
        { territory: 'APAC', channel: 'OOH', mediaBudgetUsd: 80_000 },
      ],
      deliverableIds: ['KIT-APAC-HOLIDAY'],
      dependsOnLaunchIds: [],
      competitorCategories: ['AI_CLOUD'],
      ownerDisplayName: 'Mei-Ling Zhou',
      statusHint: 'PAUSED',
    },
  ];

  const finalHead = sealSnapshot({
    campaignId: opts.campaignId,
    name: 'Q4 Broadcast & Paid Social Blitz',
    description:
      'High-stakes Q4 holiday media blitz ($3.2M) showcasing broadcast sync cliffs and partial-channel carve-out tradeoffs.',
    presetId: 'holiday-broadcast',
    projectKey: opts.projectKey,
    isExample: opts.isExample,
    revision: 4,
    referenceDateIso: '2026-11-02',
    brandCategories: ['AI_CLOUD'],
    assets,
    deliverables,
    launches,
    updatedAtIso: '2026-11-02T10:00:00.000Z',
    updatedByAccountId: opts.actorAccountId,
  });

  const s1Draft = cloneCampaignSnapshot(finalHead);
  s1Draft.revision = 1;
  s1Draft.updatedAtIso = '2026-10-29T09:00:00.000Z';
  s1Draft.launches = s1Draft.launches.filter((l) => l.id === 'HOL-301');
  const snap1 = sealSnapshot(s1Draft);

  const s2Draft = cloneCampaignSnapshot(finalHead);
  s2Draft.revision = 2;
  s2Draft.updatedAtIso = '2026-10-30T13:00:00.000Z';
  s2Draft.launches = s2Draft.launches.filter((l) => ['HOL-301', 'HOL-302'].includes(l.id));
  const snap2 = sealSnapshot(s2Draft);

  const s3Draft = cloneCampaignSnapshot(finalHead);
  s3Draft.revision = 3;
  s3Draft.updatedAtIso = '2026-11-01T15:00:00.000Z';
  s3Draft.launches = s3Draft.launches.filter((l) => l.id !== 'HOL-304');
  const snap3 = sealSnapshot(s3Draft);

  const genesisEvents: AuditEventRecord[] = [];
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap1.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'CAMPAIGN_SEEDED',
      summary: 'Seeded Q4 Broadcast & Paid Social Blitz ($3.2M) with nested broadcast/social deliverable DAG.',
      snapshotRevision: 1,
      deltas: [{ entityKind: 'CAMPAIGN', entityId: opts.campaignId, field: 'presetId', after: 'holiday-broadcast' }],
      snapshotAfter: snap1,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap2.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'LAUNCH_BOUND',
      summary: 'Bound UK follower HOL-302 to US flagship HOL-301 (Nov 30 broadcast expiry headroom 1-2d).',
      snapshotRevision: 2,
      deltas: [{ entityKind: 'LAUNCH', entityId: 'HOL-302', field: 'dependsOnLaunchIds', after: 'HOL-301' }],
      snapshotAfter: snap2,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: snap3.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'RIDER_AUDITED',
      summary: 'Bound HOL-303 DACH ($650K) — Broadcast slice blocked past Nov 30 while Paid Social ($500K) clears.',
      snapshotRevision: 3,
      deltas: [{ entityKind: 'LAUNCH', entityId: 'HOL-303', field: 'clearanceState', after: 'BLOCKED_EXPIRED' }],
      snapshotAfter: snap3,
    }),
  );
  genesisEvents.push(
    appendAuditEvent(opts.campaignId, genesisEvents, {
      timestampIso: finalHead.updatedAtIso,
      actorAccountId: opts.actorAccountId,
      actorDisplayName: opts.actorDisplayName,
      actionType: 'LAUNCH_BOUND',
      summary: 'Bound HOL-304 APAC ($550K) — OOH slice ($80K) blocked on AUD-31 while Paid Social ($470K) clears.',
      snapshotRevision: 4,
      deltas: [{ entityKind: 'LAUNCH', entityId: 'HOL-304', field: 'clearanceState', after: 'BLOCKED_CHANNEL' }],
      snapshotAfter: finalHead,
    }),
  );

  return {
    presetId: 'holiday-broadcast',
    snapshot: finalHead,
    genesisEvents,
  };
}

/**
 * Instantiates any of the 3 realistic RightsWindow presets with its head snapshot
 * and 4 verified SHA-256 genesis audit replay events (#1-#4).
 */
export function createPresetCampaign(
  presetId: PresetId,
  options?: CreatePresetOptions,
): PresetBundle {
  const resolved: Required<CreatePresetOptions> = {
    projectKey: options?.projectKey ?? 'MKT',
    campaignId: options?.campaignId ?? `camp-${presetId}`,
    actorAccountId: options?.actorAccountId ?? 'system-rightswindow',
    actorDisplayName: options?.actorDisplayName ?? 'RightsWindow Legal Ops',
    isExample: options?.isExample ?? true,
  };

  switch (presetId) {
    case 'q1-global-launch':
      return buildQ1GlobalLaunch(resolved);
    case 'summer-brand-rebrand':
      return buildSummerBrandRebrand(resolved);
    case 'holiday-broadcast':
      return buildHolidayBroadcast(resolved);
    default: {
      const exhaustive: never = presetId;
      throw new Error(`Unknown RightsWindow presetId: "${String(exhaustive)}"`);
    }
  }
}

export function listPresetCatalog(): readonly PresetCatalogEntry[] {
  return PRESET_CATALOG;
}
