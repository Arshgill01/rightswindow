# RightsWindow — Deterministic 4D Campaign Asset-Rights, Exclusivity & Launch-Slip Blocker Engine for Jira

- **Codegeist 2026 Categories:** **Apps for Business Teams ($15,000)** + **Best App with Atlassian MCP ($1,500)**
- **Live Production Install Link:** `[External Sharing Install Link]` (`https://developer.atlassian.com/console/install/d5449982-8f49-4701-801b-8834c0311467?signature=...`)
- **Demo Video (<5:00):** `[Demo Video YouTube URL]`
- **Forge App ARI:** `ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467`
- **Forge Remote MCP Endpoint:** `https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467`
- **Platform Posture:** Node.js `24.x` (`arm64`) · React 19 + Vite 6 Custom UI · **7 Jira-only scopes** · **0 external network egress** (`Runs on Atlassian` eligible) · **$0 paid LLM keys**

---

## 1. The 3-Second Business Problem

Global Marketing, Brand, Creative Agency, and Legal Operations teams run regional campaign launches in **Jira Business Projects**. Every regional launch ticket (`MKT-104 Germany Paid Social`, `MKT-103 UK Paid Social`, `MKT-105 France & Benelux`, `MKT-106 Pan-EU Retargeting`) ships composite deliverables (`VID-EMEA-CUTDOWN`, `KIT-APAC-SOCIAL`) assembled from atomic licensed assets (music sync tracks, voiceover talent, ambassador likenesses, partner logos, substantiated legal claims).

Each atomic asset is governed by bounded **4D rights**:

```text
Rights(asset) <= Territories x Channels x [validFromIso, validUntilIso] x ~CompetitorExclusivity
```

When a regional launch slips by **+6 days (`Jan 10 -> Jan 16`)** or an agency counsel emails a 3-clause license amendment rider shortening `AUD-12` in EU/DACH Paid Social, flat Jira issues stay falsely green while **4 regional launches (`$1.4M` media spend)** silently cross into copyright and exclusivity infringement.

**RightsWindow** embeds a deterministic 4D rights-clearance graph directly inside Jira:

1. **Drag-to-Slip Tripwire Simulation:** Drag `MKT-104 Germany Paid Social` right by **+6 days (`Jan 10 -> Jan 16`)**. Downstream dependency propagation shifts all 4 synced EMEA launches (`MKT-103..106`), snapping a crimson legal tripwire across `AUD-12` (`EU/UK/DACH Paid Social expires Jan 14 < Jan 16`) and flagging **`$1.4M MEDIA AT RISK · 4 EMEA LAUNCHES BLOCKED`**.
2. **Native Fail-Closed Jira Enforcement:** `rw-clearance-gate` (`jira:workflowValidator`) reads `com.rightswindow.clearance` directly in Jira Expressions (`new Date(gate.earliestExpiryMs) <= new Date()`) and blocks launch-approval transitions whenever any 4D slice is expired, unlicensed, clashing with competitor exclusivity, or missing a signed talent release (`UNKNOWN_MISSING_RELEASE`).
3. **Exact Branch-and-Bound Minimum-Cost Swap (`1,167x ROI`):** Clicking **Compute Min-Cost Swap** runs exact Branch-and-Bound optimization across the pre-cleared backup pool, proving `AUD-12 -> AUD-19 ($1,200)` restores all 4 EMEA launches and protects **`$1,400,000` (`1,167x ROI`)**, displayed side-by-side against the `$0`-fee Territory/Channel Carve-Out (`$1.4M` media reach sacrificed).
4. **RightsWindow Campaign Advisor & OAuth 2.1 Atlassian MCP (`rovo:mcp`):** Paste an unstructured 3-paragraph agency amendment email in **Atlassian Rovo** (**RightsWindow Campaign Advisor**) or connect **Claude Code / Cursor / Codex CLI** directly to `https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467`. The agent extracts structured 4D amendment clauses, invokes deterministic blast-radius and swap solvers, and stages a human-reviewable remediation draft into RightsWindow Studio.

---

## 2. 3-Minute Judge Verification Guide

### Step A — Seed Hero Campaign in `<6s` (and Clean Reset in `<4s`)
1. Open **Apps -> RightsWindow** in Jira (or click **More -> Seed / Switch Campaign** inside RightsWindow Studio).
2. Select **Q1 Global Product Launch (`$4.8M`, 6 Regional Jira Tickets `MKT-101..106`)** and click **Seed Selected Demo Campaign (`<6s`)**.
   - Auto-creates 6 regional launch tickets, seeds 4 tamper-evident SHA-256 genesis ledger frames (`#1-#4`), projects `com.rightswindow.clearance` JQL properties, and auto-wires `rw-clearance-gate` onto the launch approval workflow transition (with graceful real-time `DRIFT_DETECTED` fallback for non-admin users).
3. Click through the **4-Beat Guided Judge Strip** at the top of Studio:
   - **Beat 1:** `Drag Germany +6d (Trigger $1.4M Tripwire)` — shifts `MKT-104` (`Jan 10 -> Jan 16`), cascading across `MKT-103..106` and snapping `AUD-12` (`Jan 14` expiry).
   - **Beat 2:** `Compute $1,200 Swap (Save $1.4M)` — proves `AUD-12 -> AUD-19 ($1,200)` (`1,167x ROI`) vs `$1.4M Carve-Out`; click **Apply $1,200 Swap** to restore all 4 EMEA launches to Emerald Cleared.
   - **Beat 3:** `Unblock APAC Launch (Missing VO + Exclusivity)` — inspects `MKT-102` (`$1.5M`) held fail-closed on unsigned localization voiceover `VO-04` and `LOGO-07` Automotive exclusivity; record `VO-04`'s signed release and apply the `$0` `LOGO-11` neutral badge swap.
   - **Beat 4:** `Red-Team Agency Rider Email` — audits the preloaded 3-paragraph agency amendment email clause-by-clause and stages a remediation draft for human sign-off.
4. When finished, click **More -> Reset Demo Site (`<4s`)** to cleanly remove `[RightsWindow Example]` tickets (preserving any ticket containing human non-receipt comments) and garbage-collect all storage records.

### Step B — Connect External MCP Clients (`rovo:mcp`) in `<90s`
1. **Expose RightsWindow MCP Tools on Your Jira Site:** Open `admin.atlassian.com → Apps → Sites → <your-site> → Connected apps → RightsWindow → Details → Tools → Expose tools to MCP-compatible apps` (installed Forge `rovo:mcp` tools default to OFF per site until enabled here).
2. **Verify Per-User Consent:** In RightsWindow Studio, click **MCP** in the top bar (or **More → MCP Connect Console**) and click **Verify User Consent** (confirms caller-scoped `asUser()` access).
3. **Add the Remote MCP Endpoint** (`https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467`):

**Claude Code CLI:**
```bash
claude mcp add --transport http rightswindow https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467
```

**Cursor (`~/.cursor/mcp.json`):**
```json
{
  "mcpServers": {
    "rightswindow": {
      "url": "https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467"
    }
  }
}
```

**OpenAI Codex CLI:**
```bash
codex mcp add rightswindow --url "https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467"
```

4. **Test Any Tool Without Leaving Jira:** Inside **MCP Connect Console**, use the **Live MCP Tool Payload Tester** to execute any of the 8 `rovo:mcp` tools (`list-campaigns`, `evaluate-launch-clearance`, `simulate-date-slip`, `compute-min-cost-swap`, `audit-rights-rider`, `inspect-asset-blast-radius`, `inspect-audit-forensics`, `stage-clearance-remediation`) and inspect sub-15ms deterministic JSON payloads.

---

## 3. Seven Native Jira Surfaces + Workflow Gate + JQL + Automation + Rovo + MCP

| Module Type | Key | Business Capability |
| :--- | :--- | :--- |
| `jira:globalPage` | `rightswindow-studio` | Full Broadcast & Legal Clearance Studio: 4D Territory x Channel Matrix, SVG Dependency Arcs, Drag-to-Slip Timeline, Evidence Sheet, Time-Travel Replay Rail |
| `jira:projectPage` | `rightswindow-project-studio` | Project-scoped Clearance Studio embedded inside Jira Business Projects (`MKT`, `BRD`, `HOL`) |
| `jira:issuePanel` | `rightswindow-issue-panel` | Launch ticket clearance checklist, asset dependency strip, 1-click `+6d` slip test, 1-click swap CTA, Printable Clearance Packet export |
| `jira:issueContext` | `rightswindow-issue-context` | Compact right-rail launch spend at risk, next expiring asset cliff, dynamic lozenge (`rw-ctx-status-fn`), and Studio deep-link |
| `jira:dashboardGadget` | `rightswindow-risk-gadget` | Executive portfolio rollup (4 KPI tiles + SVG clearance bars + configurable scope/warning thresholds) |
| `jira:command` (x3) | `rw-cmd-studio`, `rw-cmd-slip`, `rw-cmd-audit` | `Cmd+K` quick actions for Slip & Swap simulation and Agency Rider + SHA-256 Chain verification with stateful `Review in Studio` handoff |
| `automation:actionProvider` | `rightswindow-automation-provider` | 7 read-only deterministic `GET` actions exposing typed `{{getRightswindow*}}` smart values to Jira Automation rules |
| `jira:workflowValidator` | `rw-clearance-gate` | Fail-closed Jira Expression validator blocking launch transitions on expired, unlicensed, unsigned, or exclusivity-clashing assets |
| `jira:entityProperty` + `jira:jqlFunction` (x2) | `com.rightswindow.clearance`, `rightsBlockedLaunches()`, `rightsUsingAsset("AUD-12")` | 8 indexed JQL search aliases (`rwClearanceState`, `rwMediaAtRiskUsd`, `rwHasExclusivityClash`, etc.) + custom JQL functions |
| `trigger` | `rightswindow-issue-updated-trigger` | Real-time `avi:jira:updated:issue` due-date slip & unverified status transition drift detector (`ignoreSelf: true`) |
| `rovo:agent` + `rovo:skill` + `rovo:mcp` | `rightswindow-clearance-officer` (**RightsWindow Campaign Advisor**), `rightswindow-mcp` | 8 shared deterministic tools serving internal Atlassian Rovo (**RightsWindow Campaign Advisor**) and external OAuth 2.1 MCP clients identically |

---

## 4. Four Deterministic Pure-TypeScript Solvers (`<15 ms`)

All domain math runs in pure TypeScript (`app/src/domain/rightswindow/`) with zero external API calls:

1. **Solver 1 — 4D Containment, Interval Union & Exclusivity Proof Solver (`clearance.ts`):** Cycle-safe DAG traversal (`CampaignLaunch -> CompositeDeliverable -> AtomicRightsAsset`), hierarchical territory containment (`GLOBAL -> US/UK/EU/DACH/APAC`, `EU -> DACH` with explicit `excludedTerritories` override), closed calendar-day interval union coverage, 4D competitor category intersection, fail-closed `UNKNOWN_MISSING_RELEASE` enforcement, and browser-verifiable Web Crypto SHA-256 `ClearanceCertificate` generation (`rw-cert-v1`).
2. **Solver 2 — Counterfactual Date-Slip & Revocation Blast-Radius Simulator (`simulator.ts`):** Downstream launch dependency propagation (`dependsOnLaunchIds`) and hypothetical territory/channel/date revocation analysis returning exact `tripwireAssets` and `newlyExposedMediaUsd`.
3. **Solver 3 — Exact Branch-and-Bound Minimum-Cost Swap & Territory Carve-Out Optimizer (`optimizer.ts`):** Proves globally optimal replacement asset swaps (`optimalityProven: true`) across pre-cleared backup assets, benchmarked side-by-side against minimum-revenue-loss territory/channel carve-outs.
4. **Solver 4 — Structured Rights Rider Audit Solver (`riderAudit.ts`):** Evaluates structured 4D amendment deltas extracted from unstructured agency emails/riders, attributing newly broken launches and dollar exposure to each triggering clause.

---

## 5. Local Build, Verification & Deployment

### Prerequisites
- Node.js `24.x` (`arm64` / LTS compatible with `package.json` `engines`)
- Forge CLI `16.x` (for `app:lint`, `app:deploy`, `app:install`)
- Google Chrome (for real-Chrome Playwright E2E verification)

### Install & Full Verification Suite
```bash
# Install workspace + Custom UI dependencies
npm run app:ci

# Build React 19 + Vite 6 Custom UI bundle (with lazy code-split standalone preview engine)
npm run ui:build

# Run domain + backend unit, property-oracle, security & integration tests
npm run app:test

# Typecheck Forge backend + domain contracts
npm run app:typecheck

# Validate Forge manifest & webpack bundle locally
npm run app:validate:manifest
npm run app:check:bundle

# Run real-Chrome Playwright E2E suite (9 surface routes x 2 themes, 6 viewports, full E2E flows)
npm run ui:smoke

# Run complete end-to-end verification pipeline in one command
npm run app:verify
```

### Deploy to Jira Cloud
```bash
npm run app:lint
npm run app:deploy
npm run app:install
```

---

## 6. Security, Privacy & `Runs on Atlassian` Architecture

- **Zero External Egress:** `app/manifest.yml` declares **0** external domains, **0** remote backends, and **0** third-party LLM keys.
- **Minimal 7 Jira-Only Scopes:** `read:jira-user`, `read:jira-work`, `write:jira-work`, `storage:app`, `read:app-data:jira`, `write:app-data:jira`, `manage:jira-configuration`.
- **Zero Restricted-Ticket Oracles:** All Jira reads enforce caller-scoped `asUser()` checks; inaccessible issues are masked as `[Restricted Launch]` with private issue keys and summaries stripped on `403`.
- **Human-in-the-Loop AI Mutations:** External MCP and Rovo agents can execute 7 read-only `GET` solvers freely, while `stage-clearance-remediation` (`CREATE`) stages pinned-revision drafts that require explicit human sign-off inside RightsWindow Studio before mutating campaign deliverables or Jira properties.
