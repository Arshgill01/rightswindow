import type {
  CampaignSnapshot,
  RightsRiderAmendment,
} from '../../../../src/domain/rightswindow/types';

export const DEFAULT_AGENCY_RIDER_EMAIL = `From: Klara Lindqvist <k.lindqvist@nordlicht-sync.de>
Subject: URGENT AMENDMENT RIDER — Pulse Synth Bed (AUD-12) Q1 EMEA Paid Social & Exclusivity
To: Global Marketing & Legal Clearance Ops

1. Shortened EMEA Paid Social Term: Due to a conflicting master synchronization option exercised in Berlin, Licensor hereby amends Grant G-AUD12-EMEA for asset AUD-12 ("Pulse Synth Bed") so that EU, UK, and DACH Paid Social distribution terminates on 2026-01-09 instead of 2026-01-14.

2. Germany (DACH) Paid Social Carve-Out: Effective immediately upon expiration on 2026-01-09, DACH Paid Social boost rights are excluded from standard regional rollover unless upgraded to a Global Master buyout track.

3. Category Exclusivity Notice: Licensor records a Consumer Electronics category hold across EU and DACH Paid Social from 2026-01-10 through 2026-02-28 on behalf of Nordisk Audio AG (Clause 9.4-B).`;

export function buildDefaultRiderAmendments(snapshot: CampaignSnapshot): RightsRiderAmendment[] {
  const audioAsset =
    snapshot.assets.find((a) => a.code === 'AUD-12') ??
    snapshot.assets.find((a) => a.kind === 'AUDIO_TRACK' && !a.isBackupPoolAsset) ??
    snapshot.assets[0];
  const assetId = audioAsset?.id ?? 'AUD-12';

  return [
    {
      id: 'clause-1',
      kind: 'RESTRICT_WINDOW',
      assetId,
      territories: ['UK', 'EU', 'DACH'],
      channels: ['PAID_SOCIAL'],
      newValidUntilIso: '2026-01-09',
      clauseText:
        'Shorten AUD-12 EU/UK/DACH Paid Social license expiration from 2026-01-14 to 2026-01-09.',
    },
    {
      id: 'clause-2',
      kind: 'EXCLUDE_TERRITORY_CHANNEL',
      assetId,
      territories: ['DACH'],
      channels: ['PAID_SOCIAL'],
      clauseText:
        'Carve out Germany (DACH) Paid Social boost distribution unless upgraded to Global Master buyout.',
    },
    {
      id: 'clause-3',
      kind: 'ADD_EXCLUSIVITY',
      assetId,
      territories: ['EU', 'DACH'],
      channels: ['PAID_SOCIAL'],
      competitorCategory: 'CONSUMER_ELECTRONICS',
      competitorName: 'Nordisk Audio AG',
      newValidFromIso: '2026-01-10',
      newValidUntilIso: '2026-02-28',
      clauseText:
        'Record Consumer Electronics category exclusivity hold across EU & DACH Paid Social (Jan 10 - Feb 28, 2026).',
    },
  ];
}
