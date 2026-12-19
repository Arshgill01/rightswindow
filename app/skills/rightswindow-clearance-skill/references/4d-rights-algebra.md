# 4D Rights Algebra & Fail-Closed Proofs

RightsWindow evaluates every Jira launch ticket along four exact dimensions:

`Rights(asset) ⊆ Territories × Channels × [validFromIso, validUntilIso] × ¬CompetitorExclusivity`

## 1. Territory Containment Hierarchy
- `GLOBAL` covers `{GLOBAL, US, UK, EU, DACH, APAC}`.
- `EU` covers `{EU, DACH}` (Germany, Austria, Switzerland).
- Explicit `excludedTerritories` on a `RightsGrant` override inherited coverage (e.g., `territories: ["EU"], excludedTerritories: ["DACH"]` covers EU outside DACH, NOT DACH).

## 2. Channels
Exact membership in `grant.channels` minus `grant.excludedChannels`:
- `WEB`, `PAID_SOCIAL`, `BROADCAST`, `PRINT`, `OOH`

## 3. Closed UTC Calendar Date Windows
- Every grant window `[validFromIso, validUntilIso]` and launch window `[windowStartIso, windowEndIso]` is a closed UTC calendar-day interval (`YYYY-MM-DD`).
- A required `(territory, channel)` cell is **covered** iff the union of matching non-excluded grants covers every calendar day from `windowStartIso` through `windowEndIso` with zero gaps.
- Launches with `<= 5` days headroom before `earliestExpiryIso` emit `EXPIRING_SOON`.

## 4. Competitor Exclusivity
- Supported categories: `AUTOMOTIVE`, `FINTECH`, `CONSUMER_ELECTRONICS`, `AI_CLOUD`, `LUXURY_RETAIL`, `BEVERAGE`, `TELECOM`, `HEALTHCARE`.
- An `ExclusivityRestriction` clashes iff its `(territories, channels, [validFromIso, validUntilIso], category)` intersects the launch's `(territories, channels, [windowStartIso, windowEndIso], launch.competitorCategories ∪ campaign.brandCategories)`.

## 5. Fail-Closed & Witness Paths
- Any referenced `AtomicRightsAsset` with `releaseStatus !== "SIGNED_VERIFIED"` fails closed (`UNKNOWN_MISSING_RELEASE` or `LICENSE_REVOKED`).
- Every block emits a deterministic witness path (`Launch -> Deliverable -> Asset`, e.g. `MKT-104 -> VID-EMEA-CUTDOWN -> AUD-12`) and a browser-verifiable SHA-256 `ClearanceCertificate` (`rw-cert-v1`).
- Jira's native `rw-clearance-gate` workflow validator fails closed when `gate.launchAllowed != true`, when `gate == null`, or when `new Date(gate.earliestExpiryMs) <= new Date()`.
