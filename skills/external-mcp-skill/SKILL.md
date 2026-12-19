---
name: rightswindow-external-mcp
description: Connect Claude Code, Cursor, or Codex CLI to RightsWindow's live Jira Forge OAuth 2.1 MCP server to evaluate 4D campaign asset-rights clearance, simulate launch-date slips, compute globally optimal minimum-cost asset swaps, audit agency rights riders, verify SHA-256 ledgers, and stage human-confirmable remediation drafts.
---

# RightsWindow External MCP Skill

RightsWindow exposes all **8 deterministic 4D rights-clearance tools** over Atlassian's hosted OAuth 2.1 Forge MCP gateway — zero local servers, zero API keys, zero external data egress (`Runs on Atlassian`).

- **Live MCP Endpoint URL:** `https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467`
- **Registered Forge App ARI:** `ari:cloud:ecosystem::app/d5449982-8f49-4701-801b-8834c0311467`
- **Transport:** Streamable HTTP with Atlassian OAuth 2.1 (`asUser()` Jira permission enforcement)

---

## 3-Step Setup (Under 3 Minutes)

### Step 1 — Enable Forge MCP in Atlassian Admin (Org Admin Once)
1. Open **`https://admin.atlassian.com`** and select your organization.
2. Navigate to **`admin.atlassian.com` → Apps → Sites → `<your-site>` → Connected apps → RightsWindow (`d5449982-8f49-4701-801b-8834c0311467`) → Details → Tools → Expose tools to MCP-compatible apps**.
3. Toggle **Expose tools to MCP-compatible apps** **ON** for your Jira Cloud site so RightsWindow's 8 tools appear in the OAuth 2.1 site picker.

### Step 2 — Prime Jira User OAuth Consent (Each User Once)
Before your first external MCP tool call, open **RightsWindow Studio** inside Jira (`Apps -> RightsWindow`) or click **Check / Prime User Consent** inside the Studio's **MCP Connect** modal (`primeUserConsent`).
- This grants Forge's `asUser()` Jira scopes (`read:jira-user`, `read:jira-work`, `write:jira-work`) once so external MCP calls do not pause on `NEEDS_AUTHENTICATION_ERR`.

### Step 3 — Add RightsWindow MCP to Your AI Client

#### Claude Code
```bash
claude mcp add --transport http rightswindow \
  https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467
```

#### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "rightswindow": {
      "url": "https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467"
    }
  }
}
```

#### Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.rightswindow]
url = "https://mcp.atlassian.com/forge/d5449982-8f49-4701-801b-8834c0311467"
```

---

## All 8 Shared Deterministic MCP Tools

| # | Tool Key | Verb | Purpose & Key Outputs |
|---|---|---|---|
| 1 | `list-campaigns` | `GET` | Lists accessible campaigns, `activeCampaignId`, blocked launch counts, and `totalMediaAtRiskUsd`. |
| 2 | `evaluate-launch-clearance` | `GET` | Runs Solver 1 (4D containment + exclusivity + fail-closed release check) on a Jira issue key (e.g. `MKT-104`) and emits a SHA-256 `certificateHash` + `primaryWitnessPath`. |
| 3 | `simulate-date-slip` | `GET` | Runs Solver 2 counterfactual slip simulation (`issueKeyOrLaunchId`, `slipDays`, `cascadeDependents`) to detect rights-expiry tripwires (`AUD-12`), `newlyBlockedLaunchKeys`, and `newlyExposedMediaUsd`. |
| 4 | `compute-min-cost-swap` | `GET` | Runs Solver 3 exact Branch-and-Bound (`optimalityProven: true`) returning `swapActionsSummary`, `totalSwapCostUsd`, `mediaProtectedUsd`, and `$0` `carveOutMediaLossUsd` comparison. |
| 5 | `audit-rights-rider` | `GET` | Runs Solver 4 on structured `amendmentsJson` extracted from an agency email/rider, returning before-vs-after breakage (`deltaMediaAtRiskUsd`, `newlyBlockedLaunchKeys`) and optimal swap remediation. |
| 6 | `inspect-asset-blast-radius` | `GET` | Lists all deliverables and regional launches using an `assetId` (e.g. `AUD-12`) plus counterfactual revocation exposure (`revokedTerritory`, `revokedChannel`). |
| 7 | `inspect-audit-forensics` | `GET` | Verifies the tamper-evident SHA-256 audit ledger (`chainValid`, `headEventHash`) and lists active Jira due-date slip / unverified-transition drift alarms. |
| 8 | `stage-clearance-remediation` | `CREATE` | Requires `confirmStage: true`. Server re-verifies 4D clearance of proposed asset swaps before staging a human-confirmable remediation draft in RightsWindow Studio (never mutates live Jira tickets directly). |

---

## Security & Permission Guarantees
- **Zero restricted-ticket oracles:** Every tool executes `asUser()`. Issues the caller cannot browse in Jira are scrubbed with word-boundary regexes to `[Restricted Launch]`, private `jiraIssueId` values are stripped, and inaccessible/nonexistent direct lookups return identical opaque responses.
- **Zero unconfirmed writes:** `stage-clearance-remediation` refuses immediately with `staged: false` and zero KVS writes if `confirmStage !== true`.
- **Consent preservation:** If user consent is missing or revoked, actions rethrow `NEEDS_AUTHENTICATION_ERR` cleanly so the OAuth 2.1 consent flow activates.

---

## 3-Minute End-to-End Verification Prompt

Paste into Claude Code or Cursor after connecting:

> "Use RightsWindow MCP to: (1) list active campaigns, (2) simulate slipping `MKT-104` by `+6` days with downstream cascade, (3) compute the exact minimum-cost asset swap vs territory carve-out, and (4) verify the SHA-256 clearance ledger. Do NOT stage any remediation draft until I confirm."
