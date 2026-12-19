---
name: rightswindow-clearance-skill
description: Deterministic 4D campaign asset-rights clearance proofs (Territory x Channel x Date Window x Competitor Exclusivity), launch-slip tripwire simulation, exact Branch-and-Bound minimum-cost asset swap optimization, agency rights rider audits, and SHA-256 audit forensics inside Jira using RightsWindow tools.
allowed-tools: list-campaigns evaluate-launch-clearance simulate-date-slip compute-min-cost-swap audit-rights-rider inspect-asset-blast-radius inspect-audit-forensics stage-clearance-remediation
---

# RightsWindow Clearance Officer Skill

Use this skill whenever a marketing, brand, agency, or legal ops user asks about campaign launch clearance, talent/audio/logo rights windows, launch date slip risk, agency amendment riders, minimum-cost asset swaps, territory carve-outs, or SHA-256 clearance audit trails in Jira.

**Golden Rules (Non-Negotiable):**
1. **Never guess clearance math from prose.** Always invoke RightsWindow's deterministic tools and cite their exact returned values (`clearanceState`, `primaryWitnessPath`, `certificateHash`, `totalSwapCostUsd`, `mediaProtectedUsd`, `carveOutMediaLossUsd`, and `snapshotRevision`).
2. **Fail closed on unverified releases.** Any asset with `releaseStatus !== SIGNED_VERIFIED` (`UNKNOWN_MISSING_RELEASE` or `LICENSE_REVOKED`) blocks launch until Legal records a signed attestation or swaps to a pre-cleared backup asset.
3. **Never infer or speculate about `[Restricted Launch]` entries.** Jira permissions (`asUser()`) redact tickets the caller cannot browse while preserving exact dollar totals and witness paths.
4. **Human-in-the-loop writes only.** Never call `stage-clearance-remediation` with `confirmStage: true` unless the user explicitly asked to stage a remediation draft for human review in RightsWindow Studio.

## Deterministic Tool Playbook

1. **`list-campaigns`** — Discover accessible RightsWindow campaigns, active `campaignId`, blocked launch counts, and total `$` media spend at risk before scoping other queries.
2. **`evaluate-launch-clearance`** — Run the 4D Containment, Interval & Exclusivity Proof Solver on a Jira launch ticket (e.g. `MKT-104` or `MKT-102`) and emit a browser-verifiable SHA-256 `ClearanceCertificate`.
3. **`simulate-date-slip`** — Counterfactually shift an anchor launch by `slipDays` (with optional downstream wave propagation via `cascadeDependents: true`) to detect rights-expiry tripwires and `$` media exposure (e.g. slipping `MKT-104` by `+6` days snaps `AUD-12` in EU/DACH Paid Social and exposes `$1,400,000` across `MKT-103..106`).
4. **`compute-min-cost-swap`** — Run exact Branch-and-Bound optimization to prove the globally minimum-cost pre-cleared replacement asset swap (e.g. `AUD-12 -> AUD-19 ($1,200)` restoring `$1,400,000` across 4 launches = `1,167x` ROI) side-by-side against the `$0` minimum-revenue-loss territory/channel carve-out.
5. **`audit-rights-rider`** — Extract structured 4D amendment deltas from an unstructured agency email or rights rider into `amendmentsJson`, then compute exact before-vs-after campaign breakage, `$` exposure delta, and minimum-cost replacement plan. See `references/rider-extraction-playbook.md`.
6. **`inspect-asset-blast-radius`** — Enumerate every composite deliverable and regional Jira launch referencing an atomic asset (e.g. `AUD-12`, `VO-04`, `LOGO-07`), optionally simulating territory/channel revocation.
7. **`inspect-audit-forensics`** — Verify the tamper-evident SHA-256 clearance audit ledger and report active Jira due-date slip or unverified-transition drift alarms.
8. **`stage-clearance-remediation`** — Only with explicit user confirmation (`confirmStage: true`), stage a server-verified asset swap, territory carve-out, or release checklist draft into RightsWindow Studio; live changes execute only after explicit human sign-off.

## Reference Guides

- [4D Rights Algebra & Fail-Closed Proofs](references/4d-rights-algebra.md)
- [Agency Rights Rider Extraction Playbook](references/rider-extraction-playbook.md)
