# RightsWindow — Devpost Submission Copy (Codegeist 2026)

- **App Name:** RightsWindow
- **Tagline:** Deterministic 4D campaign asset-rights clearance, launch-slip tripwire simulator, and minimum-cost asset swap engine for Jira Business Teams + Atlassian Rovo MCP.
- **Primary Category:** **Apps for Business Teams ($15,000)**
- **Bonus Prize Category:** **Best App with Atlassian MCP ($1,500)**
- **Live Production Install Link:** `[External Sharing Install Link]` (`https://developer.atlassian.com/console/install/d5449982-8f49-4701-801b-8834c0311467?signature=...`)
- **Demo Video (<5:00):** `[Demo Video YouTube URL]`
- **Forge App ARI:** `ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467`
- **Atlassian Remote MCP URL:** `https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467`
- **Rovo Agent Name:** `RightsWindow Campaign Advisor`
- **Per-Site Atlassian Admin MCP Toggle:** `admin.atlassian.com → Apps → Sites → <your-site> → Connected apps → RightsWindow → Details → Tools → Expose tools to MCP-compatible apps`

---

## Inspiration

Every global product launch or brand campaign coordinated in **Jira Business Projects** looks deceptively simple on a flat board: regional launch tickets (`MKT-104 Germany Paid Social`, `MKT-103 UK Paid Social`, `MKT-105 France & Benelux`, `MKT-106 Pan-EU`) move toward "Approved for Media Spend."

Behind those tickets sits a fragile web of licensed creative rights. A single 30-second regional cutdown video combines music synchronization tracks, voiceover narrators, on-camera likenesses, co-marketing partner logos, and legal benchmark claims. Each atomic asset is licensed across **four interacting dimensions**:
1. **Territories** (`GLOBAL`, `EU` inheriting `DACH`, explicit regional carve-outs)
2. **Distribution Channels** (`PAID_SOCIAL`, `WEB`, `BROADCAST`, `PRINT`, `OOH`)
3. **Closed Flight Date Intervals** (`[validFromIso, validUntilIso]`)
4. **Competitor Category Exclusivity** (`AUTOMOTIVE`, `CONSUMER_ELECTRONICS`, `LUXURY_RETAIL`, `FINTECH`, etc.) — plus signed release attestations.

In real marketing and legal ops teams, two everyday events trigger expensive launch emergencies:
- **A regional launch slips by +6 days (`Jan 10 -> Jan 16`)**, silently pushing 4 synced EMEA launches past a music sync track's `Jan 14` expiration and exposing **`$1.4M` in media spend** to takedowns and statutory penalties.
- **An agency counsel sends a 3-paragraph contract amendment rider**, shortening a regional Paid Social grant or adding a category holdback that nobody manually cross-checks against active Jira launch tickets.

We built **RightsWindow** so non-technical Marketing VPs, Brand Managers, and Legal Counsel can see, simulate, block, and optimally fix multi-territory rights conflicts inside Jira in seconds — and query the exact same deterministic proof engine from **Atlassian Rovo** or external **Claude Code / Cursor** agents over Atlassian's native `rovo:mcp` OAuth 2.1 gateway.

---

## What It Does

- **Interactive 4D Territory x Channel Proof Matrix & Witness Graph:** Visualizes every regional slice (`US`, `UK`, `EU`, `DACH`, `APAC` across `Paid Social`, `Web`, `Broadcast`, `Print`, `OOH`) alongside live SVG dependency arcs (`CampaignLaunch -> CompositeDeliverable -> AtomicRightsAsset`). Clicking any atomic asset highlights its blast radius across deliverables and regional Jira tickets.
- **Drag-to-Slip Launch Timeline & Crimson Legal Tripwires:** Dragging `MKT-104 Germany Paid Social` right by **+6 days (`Jan 10 -> Jan 16`)** propagates the wave across dependent EMEA tickets (`MKT-103..106`), snapping a vertical `AUD-12 Expiry: Jan 14` tripwire and surfacing **`$1.4M MEDIA AT RISK · 4 EMEA LAUNCHES BLOCKED`**.
- **Exact Branch-and-Bound Minimum-Cost Swap vs Territory Carve-Out:** Computes globally optimal pre-cleared backup asset substitutions (`AUD-12 -> AUD-19` for **`$1,200` saving `$1.4M` · `1,167x ROI`**) benchmarked side-by-side against `$0`-fee Territory/Channel Carve-Outs (`$1.4M` media reach lost).
- **Fail-Closed Native Jira Workflow Enforcement (`rw-clearance-gate`):** Blocks Jira transitions natively via Jira Expressions whenever an asset is expired, unlicensed, clashing with competitor exclusivity, or missing a signed talent release (`UNKNOWN_MISSING_RELEASE`, e.g., unsigned APAC voiceover `VO-04` on `MKT-102`).
- **Agency Rights Rider Red-Teaming via Rovo & Atlassian MCP (`rovo:mcp`):** **RightsWindow Campaign Advisor** and external MCP clients extract structured 4D clauses from unstructured agency amendment emails, compute clause-by-clause dollar breakage, and stage human-confirmable remediation drafts into RightsWindow Studio.
- **Browser-Verified SHA-256 Clearance Certificates & Time-Travel Replay:** Every evaluation emits a canonical `rw-cert-v1` SHA-256 certificate verified live in the browser via Web Crypto (`crypto.subtle.digest`), backed by an append-only SHA-256 hash chain with 1-click Time-Travel Replay (`#1..#4 <- LIVE NOW -> Slip Delta`) and offline Printable Clearance Packet (HTML/SVG) export.

---

## How We Built It

- **Pure-TypeScript 4D Domain Engine (`<4 ms` average pipeline latency):** Four zero-dependency solvers (`clearance.ts`, `simulator.ts`, `optimizer.ts`, `riderAudit.ts`) plus tamper-evident SHA-256 ledger (`ledger.ts`), verified against 500 seeded random 4D graphs and an independent brute-force enumeration oracle.
- **Forge Node 24 Runtime & Custom Entities (`app.storage.entities`):** Optimistic-concurrency campaign heads (`rw-head`), append-only SHA-256 audit events (`rw-event`), idempotent command records (`rw-command`), and Jira property sync outbox (`rw-outbox`).
- **Bespoke Editorial Broadcast & Legal Clearance UI (React 19 + Vite 6):** Custom `--rw-*` design system synced to Jira Light (`#F7F6F2`) and Dark (`#12161C`) themes across **7 Jira UI modules** (Global Studio, Project Studio, Issue Panel, Issue Context, Executive Risk Rollup Dashboard Gadget, `Cmd+K` Quick Modals, and Jira Automation Action Config), built with zero external CDN assets, zero inline styles, and zero external egress.
- **Shared Deterministic Tool Plane (`rovo:agent` + `rovo:skill` + `rovo:mcp` + `automation:actionProvider`):** 8 Forge `action` definitions power **RightsWindow Campaign Advisor**, external OAuth 2.1 MCP clients (`rovo:mcp`), and Jira Automation smart values (`{{getRightswindow*}}`) from a single caller-scoped (`asUser()`) security boundary.

---

## Exact 4:15 Single-Story Demo Video Storyboard

One continuous narrative following **Maya Chen (Global Marketing & Rights Ops)** clearing the **$4.8M Q1 Global Product Launch** (`MKT-101..106`):

- **`0:00 - 0:30` | The $4.8M Launch Board & Hidden Legal Cliff:**
  - Start on the Jira Business board (`MKT-101..106`) and Executive Dashboard Gadget (`$3.3M` cleared, `$1.5M` APAC fail-closed hold, `4` tight EMEA windows).
  - Open `MKT-104 Germany Paid Social` (`$400K`): flat Jira fields look healthy, while the embedded RightsWindow Issue Panel warns `AUD-12` expires `Jan 14` (only `4 days` of headroom).
- **`0:30 - 1:20` | Dragging Germany +6 Days Snaps the $1.4M Crimson Tripwire:**
  - Jump into **RightsWindow Clearance Studio**. Highlight the 4D Territory x Channel Proof Matrix and SVG Dependency Graph (`MKT-104 -> VID-EMEA-CUTDOWN -> AUD-12`).
  - Drag `MKT-104` right by **+6 days (`Jan 10 -> Jan 16`)** on the Launch Timeline. Downstream cascade shifts `MKT-103`, `MKT-105`, and `MKT-106` across the bright crimson `AUD-12 Expiry: Jan 14` tripwire, flashing **`$1.4M MEDIA AT RISK · 4 EMEA LAUNCHES BLOCKED`**.
  - Show `rw-clearance-gate` blocking the Jira launch approval transition fail-closed.
- **`1:20 - 2:10` | Branch-and-Bound Proves the $1,200 Swap (`1,167x ROI`):**
  - Click **Compute Min-Cost Swap**. Inspect the Side-by-Side Decision Card in the Right Evidence Sheet: **`$1,200 Asset Swap` (`AUD-12 -> AUD-19`, `1,167x ROI`, restores all 4 EMEA launches)** vs **`$1.4M Territory/Channel Carve-Out` (`$0` fee, sacrifices all EMEA Paid Social/Web reach)**.
  - Click **Apply $1,200 Swap**: watch all 4 EMEA launches turn **Emerald Cleared** through `Jun 30, 2026`, inspect the browser-verified Web Crypto SHA-256 `ClearanceCertificate`, and export the **Printable Clearance Packet (HTML/SVG)**.
- **`2:10 - 2:55` | Fail-Closed APAC Release Attestation & Exclusivity Swap (`MKT-102`):**
  - Click `MKT-102 APAC Paid Social & Web` (`$1.5M`), blocked fail-closed by two distinct legal hazards: unsigned voiceover release (`VO-04`, `UNKNOWN_MISSING_RELEASE`) and `LOGO-07` `AUTOMOTIVE` competitor exclusivity clash.
  - Record `VO-04`'s countersigned talent release attestation and swap `LOGO-07 -> LOGO-11 ($0)` neutral badge — bringing all **6/6 global launches (`$4.8M`)** to 100% Emerald Cleared.
- **`2:55 - 3:45` | External Claude Code MCP (`rovo:mcp`) + Rovo Agency Rider Red-Teaming:**
  - Click **MCP** in the top bar to open **MCP Connect Console** (`admin.atlassian.com → Apps → Sites → <your-site> → Connected apps → RightsWindow → Details → Tools → Expose tools to MCP-compatible apps`), show the zero-key OAuth 2.1 endpoint (`https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467`), and run **Claude Code** connected over `rovo:mcp` (alongside **RightsWindow Campaign Advisor**).
  - Feed the incoming 3-paragraph Nordlicht agency amendment email on `MKT-104`: watch the agent extract 3 structured 4D clauses, call `audit-rights-rider` and `compute-min-cost-swap`, and call `stage-clearance-remediation` to place a pinned-revision human-reviewable draft into Studio.
- **`3:45 - 4:15` | Human Sign-Off, SHA-256 Time-Travel Replay & `<4s` Clean Reset:**
  - Approve the staged MCP draft in `Ledger & Assets`, scrub the **Bottom Time Rail (`#1..#4 <- LIVE NOW`)** to verify historical SHA-256 chain integrity, preview Jira Automation `{{getRightswindowClearance.*}}` smart values, and show `<4s` clean demo reset.

---

## Challenges We Ran Into

- **Hierarchical Territory & Carve-Out Algebra:** Modeling real licensing contracts required supporting hierarchical inheritance (`GLOBAL` covering `EU` covering `DACH`) combined with explicit carve-outs (`territories: ['EU'], excludedTerritories: ['DACH']`) and contiguous multi-grant date interval unions without false clearances.
- **Jira Expression Sandbox Constraints in `jira:workflowValidator`:** Jira Cloud workflow validators execute in a restricted expression sandbox where methods like `Date.getTime()` or `.toISOString()` fail validation; projecting pre-computed UTC epoch boundaries (`earliestExpiryMs`) enabled real-time wall-clock expiry blocking via `new Date(gate.earliestExpiryMs) <= new Date()`.
- **Zero Restricted-Ticket Oracles Across AI & MCP Surfaces:** Ensuring neither Rovo nor external MCP clients can infer existence or metadata of restricted Jira launch tickets required strict caller-scoped `asUser()` resolution and word-boundary `[Restricted Launch]` redaction on `403`.

---

## Accomplishments That We're Proud Of

- **3-Second Visual Clarity for Non-Technical Business Teams:** Turning 4-dimensional legal licensing math into a tactile Broadcast & Legal Clearance Studio that any Marketing VP, Brand Director, or Legal Ops lead understands immediately.
- **True `Runs on Atlassian` Zero-Egress Compliance:** Zero external URLs, zero third-party API keys, 7 Jira-only scopes, sub-4ms deterministic solvers, and browser-verifiable Web Crypto SHA-256 clearance proofs.
- **Unified Internal Rovo + External OAuth 2.1 MCP Tool Architecture:** Identical deterministic guarantees whether invoked from Jira Studio, `Cmd+K`, Jira Automation rules, Atlassian Rovo, or Claude Code / Cursor over `rovo:mcp`.

---

## What's Next for RightsWindow

- Multi-currency media spend rollups and regional agency rate-card import templates.
- Automated pre-expiry Slack/email digest triggers via Jira Automation smart-value recipes at 30, 14, and 5 days of remaining rights headroom.
- Confluence campaign brief macros embedding live SHA-256 Clearance Certificates directly inside creative launch playbooks.
