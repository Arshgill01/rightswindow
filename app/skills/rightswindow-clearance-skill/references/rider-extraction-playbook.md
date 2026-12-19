# Agency Rights Rider Extraction Playbook

When a user pastes an unstructured agency email, talent amendment, or music sync rider, translate every legal clause into a JSON array of `RightsRiderAmendment` objects and call `audit-rights-rider`.

## Supported `RightsRiderAmendmentKind` Values

1. `RESTRICT_WINDOW` — Shortens an asset's `validUntilIso` (or delays `validFromIso`) in specified `territories` and `channels`.
2. `EXTEND_WINDOW` — Extends an asset's `validUntilIso` in specified `territories` and `channels`.
3. `EXCLUDE_TERRITORY_CHANNEL` — Carves out specified `territories` and/or `channels` from an asset's active grants.
4. `REVOKE_ASSET` — Revokes an asset globally (`LICENSE_REVOKED`).
5. `ADD_EXCLUSIVITY` — Adds a `competitorCategory` (`AUTOMOTIVE`, `FINTECH`, `CONSUMER_ELECTRONICS`, `AI_CLOUD`, `LUXURY_RETAIL`, `BEVERAGE`, `TELECOM`, `HEALTHCARE`) + `competitorName` block over specified `territories`, `channels`, and `[newValidFromIso, newValidUntilIso]`.
6. `REQUIRE_RELEASE_REVERIFICATION` — Downgrades `releaseStatus` to `PENDING_LEGAL` (`UNKNOWN_MISSING_RELEASE`, fail-closed).
7. `SLIP_LAUNCH_DATE` — Shifts a `launchId` by signed integer `slipDays`.

## Worked Extraction Example

**Agency Email Excerpt:**
> Effective immediately, Pulse Synth Bed (`AUD-12`) EU and DACH Paid Social clearance is shortened to end `2026-01-11` due to publisher sync dispute, and Germany Paid Social (`MKT-104`) moves out `+4` days while German localization clears.

**`amendmentsJson` Passed to `audit-rights-rider`:**
```json
[
  {
    "id": "clause-1",
    "kind": "RESTRICT_WINDOW",
    "clauseText": "Shorten AUD-12 EU/DACH Paid Social grant to end 2026-01-11.",
    "assetId": "AUD-12",
    "territories": ["EU", "DACH"],
    "channels": ["PAID_SOCIAL"],
    "newValidUntilIso": "2026-01-11"
  },
  {
    "id": "clause-2",
    "kind": "SLIP_LAUNCH_DATE",
    "clauseText": "Move Germany Paid Social launch out by +4 days.",
    "launchId": "MKT-104",
    "slipDays": 4
  }
]
```

## Post-Audit Workflow
1. Report `validClauseCount`, `unparsedOrInvalidClauseCount` (never hide invalid clauses!), `newlyBlockedLaunchKeys`, `deltaMediaAtRiskUsd`, and `recommendedSwapSummary`.
2. Ask the user whether to stage the verified minimum-cost swap into RightsWindow Studio.
3. Only after explicit confirmation, invoke `stage-clearance-remediation` with `confirmStage: true`, `remediationType: "ASSET_SWAP"`, `fromAssetId`, and `toAssetId`.
