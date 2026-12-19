# RightsWindow — Architecture Specification & Frozen Wave 0 Contracts

- **Product:** **RightsWindow** — Multi-Territory Campaign Asset-Rights, Exclusivity & Launch-Slip Blocker Engine for Jira
- **Codegeist 2026 Track:** **Apps for Business Teams ($15,000)** + **Best App with Atlassian MCP ($1,500)**
- **Registered Forge App ARI:** `ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467` *(IMMUTABLE — never overwrite or re-register)*
- **Runtime & Compliance:** Node.js `24.x` (`arm64`), React 19 + Vite 6 Custom UI, Forge CLI 16, **7 Jira-only scopes**, **0 external egress** (`Runs on Atlassian` eligible), **$0 paid LLM cost**, **NO `graph:connector`**.

---

## 1. Problem & 3-Second Value Proposition

Global Marketing, Brand, Agency, and Legal Ops teams coordinate multi-region campaign launches inside **Jira Business Projects**. Every regional launch ticket (`MKT-104 Germany Paid Social`, `MKT-103 UK Paid Social`, `MKT-105 France/Benelux Paid Social`, `MKT-106 Pan-EU Retargeting`) depends on composite deliverables (Hero Cutdown Videos, Launch Decks, Social Kits) composed of atomic licensed assets (Voiceover Talent, Music Sync Tracks, Customer Logos, Legal Claims).

Each atomic asset carries bounded **4D rights constraints**:

$$\text{Rights}(a) \subseteq \text{Territories} \times \text{Channels} \times [\text{validFromIso}, \text{validUntilIso}] \times \overline{\text{CompetitorExclusivity}}$$

When a regional launch slips by **+6 days (`Jan 10 → Jan 16`)** or Legal receives an agency amendment rider restricting `AUD-12` in EU/DACH Paid Social after `Jan 14`, flat Jira issues stay falsely green while **4 regional launches (`$1.4M` media spend)** silently cross into legal infringement.

**RightsWindow** turns Jira into a live deterministic rights-clearance graph:
1. Drag `MKT-104 Germany Paid Social` **+6 days (`Jan 10 → Jan 16`)** on the interactive Launch Timeline.
2. Precedence propagation cascades the slip across the 4 synced EMEA launches (`MKT-103..106`), snapping a **crimson legal tripwire** on `AUD-12` (`EU/DACH Paid Social expires Jan 14 < Jan 16`) and blocking **`$1.4M`** of media spend (enforced natively by `rw-clearance-gate` `jira:workflowValidator`).
3. Click **Compute Min-Cost Swap**: exact Branch-and-Bound proves `AUD-12 → AUD-19 ($1,200)` restores all 4 EMEA launches for **`$1,200` vs `$1.4M` exposure (`1,167×` ROI)**, side-by-side against the minimum-revenue-loss territory/channel carve-out.
4. Paste or read an unstructured 3-paragraph agency rider email via **Rovo Clearance Officer** or **Claude Code / Cursor over OAuth 2.1 `rovo:mcp`** — the agent extracts structured 4D deltas, runs deterministic blast-radius & swap optimization, and stages a human-confirmable remediation draft straight into RightsWindow Studio.

---

## 2. 4D Domain Model (`app/src/domain/rightswindow/types.ts`)

### 2.1 Graph Hierarchy
`CampaignLaunch` $\to$ `CompositeDeliverable` (DAG; supports nested `childDeliverableIds`) $\to$ `AtomicRightsAsset`

### 2.2 Four Dimensions & Exact Algebra
1. **Territories:** `Territory = 'US' | 'UK' | 'EU' | 'DACH' | 'APAC' | 'GLOBAL'`
   - **Hierarchy containment:**
     - `GLOBAL` covers `{GLOBAL, US, UK, EU, DACH, APAC}`.
     - `EU` covers `{EU, DACH}` (Germany/Austria/Switzerland).
     - Any territory explicitly listed in `grant.excludedTerritories` overrides inherited coverage (e.g. `territories: ['EU'], excludedTerritories: ['DACH']` covers `EU` outside `DACH`, not `DACH`; `territories: ['GLOBAL'], excludedTerritories: ['APAC']` covers everything except `APAC`).
2. **Channels:** `Channel = 'WEB' | 'PAID_SOCIAL' | 'BROADCAST' | 'PRINT' | 'OOH'`
   - Exact membership in `grant.channels` minus `grant.excludedChannels`.
3. **Date Window:** Closed ISO-date intervals `[validFromIso, validUntilIso]` (`YYYY-MM-DD`, interpreted as UTC calendar days `[00:00:00.000Z .. 23:59:59.999Z]`).
   - A required `(territory, channel)` slice over `[launchStart, launchEnd]` is **covered** iff the union of all matching non-excluded `RightsGrant` intervals for that asset contains every day in `[launchStart, launchEnd]` with zero gaps.
   - `earliestExpiryIso` is the earliest effective end date among grants covering active required slices; `earliestExpiryMs` is `Date.parse(earliestExpiryIso + 'T23:59:59.999Z')`.
4. **Competitor Exclusivity:** `CompetitorCategory = 'AUTOMOTIVE' | 'FINTECH' | 'CONSUMER_ELECTRONICS' | 'AI_CLOUD' | 'LUXURY_RETAIL' | 'BEVERAGE' | 'TELECOM' | 'HEALTHCARE'`
   - An `ExclusivityRestriction` clashes iff its `(territories, channels, [validFromIso, validUntilIso], category)` intersects the launch's `(territories, channels, [windowStartIso, windowEndIso], launch.competitorCategories ∪ campaign.brandCategories)`.

### 2.3 Fail-Closed Invariant
- If any referenced `AtomicRightsAsset` has `releaseStatus !== 'SIGNED_VERIFIED'` (`UNSIGNED`, `PENDING_LEGAL`, `EXPIRED_RELEASE`, `REVOKED`), Solver 1 MUST fail closed (`isCleared = false`, `workflowGate.launchAllowed = false`, emitting `UNKNOWN_MISSING_RELEASE` or `LICENSE_REVOKED`).
- Missing or unprojected `com.rightswindow.clearance.gate` fails closed in `rw-clearance-gate`.

---

## 3. Four Pure-TypeScript Deterministic Solvers (`<15 ms`)

All solvers live in `app/src/domain/rightswindow/` with **zero Forge or Node runtime dependencies** (except pure Web Crypto / `node:crypto` SHA-256 helper usable in both Node 24 and browser Custom UI).

### Solver 1 — 4D Containment, Interval & Exclusivity Proof Solver (`clearance.ts`)
- Traverses `CampaignLaunch → CompositeDeliverable → AtomicRightsAsset` (cycle-safe DFS/BFS).
- Evaluates every `(territory, channel)` cell across `[windowStartIso, windowEndIso]`, fail-closed release checks, interval union coverage, and 4D exclusivity intersections.
- Emits:
  - Per-cell `MatrixCellStatus[]` (`CLEARED`, `EXPIRING_SOON` when headroom `≤ 5` days, or specific `BLOCKED_*` / `UNKNOWN_MISSING_RELEASE` / `LICENSE_REVOKED`).
  - Exact `RightsViolation[]` with full witness path (`MKT-104 → VID-EMEA-HERO → AUD-12`).
  - Browser-verifiable SHA-256 **`ClearanceCertificate`** (`version: 'rw-cert-v1'`, canonical JSON + `digestSha256`).
  - **`WorkflowGateProjection`** projected onto Jira issue property `com.rightswindow.clearance`.

### Solver 2 — Counterfactual Slip-Date & License-Revocation Blast-Radius Simulator (`simulator.ts`)
- **`simulateDateSlip(snapshot, { launchId, slipDays, cascadeDependents = true, includeSwapPreview = true })`**:
  - Propagates `slipDays` downstream along `dependsOnLaunchIds` when `cascadeDependents` is true.
  - Diffs Solver 1 evaluations before vs after, computing `newlyBlockedLaunchIds`, `newlyExposedMediaUsd`, `totalMediaAtRiskUsd`, and exact `tripwireAssets` (`AUD-12` expiring `2026-01-14 < 2026-01-16`).
- **`simulateRevocation(snapshot, { assetId, revokedTerritories?, revokedChannels?, effectiveFromIso?, revokeEntireAsset?, addedExclusivity?, includeSwapPreview? })`**:
  - Applies hypothetical territory/channel/date revocation or exclusivity addition to an asset and returns exact campaign-wide blast radius across deliverables and regional launches.

### Solver 3 — Exact Branch-and-Bound Minimum-Cost Substitution & Territory Carve-Out Optimizer (`optimizer.ts`)
- **Phase A (Exact Branch-and-Bound Asset Substitution):**
  - Identifies blocking assets referenced by target launches and candidate verified replacement assets (`releaseStatus === 'SIGNED_VERIFIED'`, matching `kind` and compatible `roleTag` or `replacesAssetIds`).
  - Runs depth-first Branch-and-Bound with admissible lower bound and deterministic tie-breaking (`totalSwapCostUsd`, then swap count, then lexicographic asset IDs) to prove globally optimal minimum-cost swap (`optimalityProven: true`, e.g. `AUD-12 → AUD-19 ($1,200)` restoring all 4 EMEA launches and protecting `$1.4M`).
- **Phase B (Minimum-Revenue-Loss Territory/Channel Carve-Out):**
  - Evaluates dropping only the blocked `(launchId, territory, channel)` slices from affected launches, computing `totalMediaLossUsd` vs `preservedMediaUsd` so Business/Legal leaders see the exact `$1,200 swap vs $1,400,000 carve-out` decision table.

### Solver 4 — Structured Rights Rider Audit Solver (`riderAudit.ts`)
- Accepts `riderSourceText` (agency email/rider prose) + `amendments: RightsRiderAmendment[]` (structured 4D deltas extracted by Rovo Clearance Officer or Claude Code MCP).
- Validates every amendment (flagging unknown asset IDs or invalid dates fail-closed), applies all amendments to a pure clone of the campaign, runs Solver 1 before vs after, attributes every newly broken launch and `$` exposure to its triggering clause, and invokes Solver 3 to produce a ready-to-stage remediation swap plan.

### Tamper-Evident Audit Ledger & Time-Travel Replay (`ledger.ts`)
- Append-only SHA-256 hash chain (`previousHash → eventHash`) stored in `rw-event`, independently verifiable via `verifyAuditChain` in both backend and browser.
- Every preset seeds **4 realistic genesis events (`#1–#4`)** so Time-Travel Replay works immediately on first load.

---

## 4. Three Realistic Business Presets (`presets.ts`)

### Preset 1 (Hero): `q1-global-launch` — **Q1 Global Product Launch** (`$4.8M` Total Media Budget)
- **Reference Date:** `2026-01-05`
- **6 Regional Jira Launches (`MKT-101` .. `MKT-106`):**
  1. `MKT-101` — **US Hero Broadcast & Web** (`US`, `['BROADCAST', 'WEB']`, `2026-01-06..2026-01-24`, `$1,900,000`) — Cleared (`AUD-12` US grant valid through `2026-03-31`).
  2. `MKT-102` — **APAC Paid Social & Web** (`APAC`, `['WEB', 'PAID_SOCIAL']`, `2026-01-08..2026-01-22`, `$1,500,000`) — Starts **FAIL-CLOSED BLOCKED**: unsigned localization release (`VO-04`, `UNKNOWN_MISSING_RELEASE`) + customer logo (`LOGO-07`) `AUTOMOTIVE` competitor exclusivity clash — immediate first-load demo hook for fail-closed verification + swap!
  3. `MKT-103` — **UK Paid Social & Web** (`UK`, `['PAID_SOCIAL', 'WEB']`, `2026-01-05..2026-01-12`, `$450,000`, `dependsOnLaunchIds: ['MKT-104']`) — Cleared (`EXPIRING_SOON`, 2d headroom before `AUD-12` `Jan 14`).
  4. `MKT-104` — **Germany (DACH) Paid Social** (`DACH`, `['PAID_SOCIAL']`, `2026-01-05..2026-01-10`, `$400,000`) — **EMEA Anchor Launch**, Cleared (`EXPIRING_SOON`, 4d headroom). Dragging `+6 days` (`Jan 10 → Jan 16`) cascades across `MKT-103..106`, snapping crimson tripwire on `AUD-12` and exposing **`$1,400,000`** across all 4 EMEA launches! Seeded with realistic 3-paragraph agency amendment email for Rovo/MCP red-teaming.
  5. `MKT-105` — **France & Benelux Paid Social** (`EU`, `['PAID_SOCIAL']`, `2026-01-07..2026-01-12`, `$300,000`, `dependsOnLaunchIds: ['MKT-104']`) — Cleared (`EXPIRING_SOON`, 2d headroom).
  6. `MKT-106` — **Pan-EU Retargeting & Web** (`EU`, `['PAID_SOCIAL', 'WEB']`, `2026-01-08..2026-01-13`, `$250,000`, `dependsOnLaunchIds: ['MKT-104']`) — Cleared (`EXPIRING_SOON`, 1d headroom).
  - *Exact Budget Verification:* `$1.9M + $1.5M + ($450K + $400K + $300K + $250K = $1.4M) = $4,800,000`.
- **4 Composite Deliverables:** `VID-HERO-GLOBAL`, `VID-EMEA-CUTDOWN`, `KIT-APAC-SOCIAL`, `DECK-EXEC-LAUNCH`.
- **10 Atomic Rights Assets** (incl. `AUD-12` Pulse Synth Bed expiring `2026-01-14` in UK/EU/DACH Paid Social, pre-cleared backup `AUD-19` Horizon Pulse Global `$1,200` valid through `2026-06-30`, premium backup `AUD-24` `$4,800`, voiceover `VO-01`, unsigned APAC VO `VO-04`, customer logo `LOGO-07` w/ `AUTOMOTIVE` exclusivity clash, backup `LOGO-11` `$0` pre-cleared generic badge, stock footage `STK-03`, legal claim `CLM-01`, hero photography `PHO-02`).

### Preset 2: `summer-brand-rebrand` — **Global Brand Rebrand Rollout** (`$2.1M` Total Media Budget)
- **4 Regional Launches** (`BRD-201..204` across US, UK, EU/DACH, APAC) featuring celebrity likeness & editorial photography exclusivity clashes (`LUXURY_RETAIL` / `CONSUMER_ELECTRONICS`) + pre-cleared backup photography pool.

### Preset 3: `holiday-broadcast` — **Q4 Broadcast & Paid Social Blitz** (`$3.2M` Total Media Budget)
- **4 Regional Launches** (`HOL-301..304` across US, UK, DACH, APAC) featuring music sync broadcast expiry cliffs + high-cost broadcast vs low-cost Paid Social territory carve-out tradeoffs.

---

## 5. Forge Platform Surface, Storage & Security Design

### 5.1 Scopes & Compliance (`app/manifest.yml`)
- **7 Jira-only scopes:** `read:jira-user`, `read:jira-work`, `write:jira-work`, `storage:app`, `read:app-data:jira`, `write:app-data:jira`, `manage:jira-configuration`.
- **0 external egress:** No `permissions.external`, no third-party LLM keys, 100% `Runs on Atlassian` eligible.
- **`manage:jira-configuration`:** Used strictly to 1-click auto-wire `rw-clearance-gate` onto a dedicated demo workflow/scheme during `seedPresetCampaign` with graceful non-admin fallback to real-time `DRIFT_DETECTED` alarms.

### 5.2 Custom Entities (`app.storage.entities`)
- `rw-head` — Optimistic-concurrency campaign snapshot head (`stamp`, `revision`, `manifestHash`, `eventHash`, `projectKey`, `isExample`).
- `rw-event` — Tamper-evident SHA-256 audit events (`sequence`, `previousHash`, `eventHash`, `body`).
- `rw-command` — Idempotent command ledger (`requestHash`, `result`).
- `rw-outbox` — Jira property/receipt sync outbox (`status`, `payload`).

### 5.3 Seven Jira UI Surfaces + Automation + Rovo + MCP
- **7 UI Surfaces:** `jira:globalPage` (`rightswindow-studio`), `jira:projectPage` (`rightswindow-project-studio`), `jira:issuePanel` (`rightswindow-issue-panel`), `jira:issueContext` (`rightswindow-issue-context` + dynamic `rw-ctx-status-fn`), `jira:dashboardGadget` (`rightswindow-risk-gadget`), `jira:command` ×3 (`rw-cmd-studio`, `rw-cmd-slip`, `rw-cmd-audit`), `automation:actionProvider` (`rightswindow-automation-provider`).
- **Native Jira Gate & Search:**
  - `jira:workflowValidator` (`rw-clearance-gate`, company- & team-managed, valid Jira Expression `new Date(gate.earliestExpiryMs) <= new Date()` — **never** `.getTime()`, **never** `.toISOString()`).
  - `jira:entityProperty` (`com.rightswindow.clearance`, 8 JQL search aliases: `rwCampaignId`, `rwLaunchId`, `rwTerritory`, `rwClearanceState`, `rwIsCleared`, `rwBlockedAssetCount`, `rwMediaAtRiskUsd`, `rwHasExclusivityClash`).
  - 2 `jira:jqlFunction`s: `rightsBlockedLaunches()`, `rightsUsingAsset("AUD-12")`.
  - `trigger` (`avi:jira:updated:issue`, `ignoreSelf: true`): real-time Jira due-date slip detector & status drift alarm with changelog check & deduplication.
- **8 Shared Deterministic Actions (`rovo:agent` + `rovo:skill` + `rovo:mcp`, first 7 `GET` actions also wired into `automation:actionProvider`):**
  1. `list-campaigns` (`GET`)
  2. `evaluate-launch-clearance` (`GET`)
  3. `simulate-date-slip` (`GET`)
  4. `compute-min-cost-swap` (`GET`)
  5. `audit-rights-rider` (`GET`)
  6. `inspect-asset-blast-radius` (`GET`)
  7. `inspect-audit-forensics` (`GET`)
  8. `stage-clearance-remediation` (`CREATE`)

### 5.4 Hard-Won Platform Guardrails
- **Lazy project discovery:** `getBootstrap()` NEVER runs full Jira project scanning; `listCompatibleProjects()` is invoked lazily when opening the Seed Campaign modal (`getBootstrap()` stays `<2s` and `≤3` Jira REST calls).
- **Clean Demo Reset:** `resetDemoSite()` deletes `[RightsWindow Example]` tickets even when RightsWindow posted its own `com.rightswindow.receipt` ADF comments (preserving issues only if non-receipt human comments exist) and garbage-collects all KVS chunk blobs.
- **Zero Restricted-Ticket Oracles:** All `asUser()` checks mask inaccessible issue keys/summaries as `[Restricted Launch]` with word-boundary regexes and strip private Jira IDs on `403`.

---

## 6. Strict Wave 1 File Ownership Map (Zero Merge Conflicts)

### Frozen by Wave 0 (DO NOT MODIFY in Wave 1 without Coordinator approval)
- `specs/00-rightswindow-architecture.md`
- `app/manifest.yml`
- `app/src/domain/rightswindow/types.ts`
- `app/src/handlers/resolverContract.ts`
- `package.json`, `app/package.json`, `app/tsconfig.json`, `app/static/rightswindow-ui/package.json`, `app/static/rightswindow-ui/tsconfig.json`, `app/static/rightswindow-ui/vite.config.ts`

### Worker 1: `rw-domain-engine` (Pure TS — ZERO `@forge/*` imports)
- `app/src/domain/rightswindow/territories.ts`
- `app/src/domain/rightswindow/clearance.ts`
- `app/src/domain/rightswindow/simulator.ts`
- `app/src/domain/rightswindow/optimizer.ts`
- `app/src/domain/rightswindow/riderAudit.ts`
- `app/src/domain/rightswindow/ledger.ts`
- `app/src/domain/rightswindow/presets.ts`
- `app/src/domain/rightswindow/index.ts`
- `app/tests/domain/*.test.ts`

### Worker 2: `rw-forge-backend` (Forge Runtime, Jira Adapter, Actions, Handlers & Skill)
- `app/src/storage/rightsStore.ts`
- `app/src/services/jiraAdapter.ts`
- `app/src/services/redactionService.ts`
- `app/src/services/rightsCommandService.ts`
- `app/src/handlers/resolver.ts`
- `app/src/handlers/issueContextStatus.ts`
- `app/src/handlers/jqlFunctions.ts`
- `app/src/handlers/issueTrigger.ts`
- `app/src/actions/rightsActions.ts`
- `app/src/index.ts`
- `app/skills/rightswindow-clearance-skill/**`
- `app/tests/backend/*.test.ts`

### Worker 3: `rw-bespoke-ui` (Custom UI React 19 + Interactive SVG + Smoke Tests)
- `app/static/rightswindow-ui/src/**`
- `app/static/rightswindow-ui/index.html` *(must retain `<meta name="darkreader-lock" />`)*
- `app/static/rightswindow-ui/public/icons/**`
- `app/tests/ui-smoke.spec.mjs`
