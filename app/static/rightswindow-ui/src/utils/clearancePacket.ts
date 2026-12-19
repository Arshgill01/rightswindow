import type {
  CampaignLaunch,
  CampaignSnapshot,
  LaunchClearanceEvaluation,
  MinCostSwapPlan,
} from '../../../../src/domain/rightswindow/types';
import {
  formatChannelLabel,
  formatClearanceLabel,
  formatShortDate,
  formatTerritoryShort,
  formatUsdExact,
} from './formatters';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface ClearancePacketInput {
  snapshot: CampaignSnapshot;
  launch: CampaignLaunch;
  evaluation: LaunchClearanceEvaluation;
  headEventHash: string;
  swapPlan?: MinCostSwapPlan | null;
  slipDays?: number;
}

export function buildPrintableClearancePacketHtml(input: ClearancePacketInput): {
  filename: string;
  html: string;
} {
  const { snapshot, launch, evaluation, headEventHash, swapPlan, slipDays = 0 } = input;
  const issueLabel = launch.jiraIssueKey || launch.launchCode;
  const verdictText = formatClearanceLabel(evaluation.clearanceState);
  const verdictColor = evaluation.isCleared ? '#065F46' : '#991B1B';
  const verdictBg = evaluation.isCleared ? '#ECFDF5' : '#FEF2F2';

  const cellsRows = evaluation.matrixCells
    .map(
      (cell) => `
      <tr>
        <td>${escapeHtml(formatTerritoryShort(cell.territory))}</td>
        <td>${escapeHtml(formatChannelLabel(cell.channel))}</td>
        <td><strong>${escapeHtml(formatClearanceLabel(cell.state))}</strong></td>
        <td>${escapeHtml(formatShortDate(cell.earliestExpiryIso, true))}</td>
        <td>${cell.headroomDays !== null ? `${cell.headroomDays} days` : 'N/A'}</td>
        <td>${escapeHtml(formatUsdExact(cell.mediaBudgetUsd))}</td>
      </tr>`,
    )
    .join('');

  const violationsHtml =
    evaluation.violations.length === 0
      ? '<p>Zero blocking 4D rights, talent release, or competitor exclusivity violations detected.</p>'
      : `<ul>${evaluation.violations
          .map(
            (v) =>
              `<li><strong>${escapeHtml(v.witness.formattedPath)}</strong>: ${escapeHtml(v.reason)}</li>`,
          )
          .join('')}</ul>`;

  const swapSectionHtml = swapPlan
    ? `<section class="box">
        <h2>Remediation Comparison: Min-Cost Asset Swap vs Territory Carve-Out</h2>
        <p><strong>Recommended Strategy:</strong> ${escapeHtml(swapPlan.recommendedStrategy)}</p>
        <p><strong>Min-Cost Swap (${escapeHtml(formatUsdExact(swapPlan.bestSwapPlan.totalSwapCostUsd))}):</strong> ${escapeHtml(swapPlan.bestSwapPlan.summary)}</p>
        <p><strong>Territory/Channel Carve-Out (${escapeHtml(formatUsdExact(swapPlan.bestCarveOutPlan.totalMediaLossUsd))} media sacrificed):</strong> ${escapeHtml(swapPlan.bestCarveOutPlan.summary)}</p>
      </section>`
    : '';

  const badgeFill = evaluation.isCleared ? '#10B981' : '#DC2626';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>RightsWindow Clearance Packet - ${escapeHtml(issueLabel)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #F7F6F2; color: #14181F; margin: 24px; line-height: 1.5; }
    .sheet { max-width: 920px; margin: 0 auto; background: #FFFFFF; border: 1px solid #C7C1B0; border-radius: 10px; padding: 28px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #14181F; padding-bottom: 16px; margin-bottom: 20px; }
    h1 { font-size: 22px; margin: 4px 0; }
    h2 { font-size: 15px; text-transform: uppercase; letter-spacing: 0.05em; color: #37404E; margin-top: 0; }
    .verdict { padding: 8px 14px; border-radius: 999px; font-weight: 700; font-size: 13px; background: ${verdictBg}; color: ${verdictColor}; border: 1px solid ${verdictColor}; }
    .box { border: 1px solid #DCD7C9; border-radius: 8px; padding: 16px; margin-bottom: 16px; background: #FAF9F5; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #DCD7C9; }
    th { background: #EFECE4; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
    pre { background: #EFECE4; padding: 10px; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; word-break: break-all; }
  </style>
</head>
<body>
  <main class="sheet">
    <header class="header">
      <div>
        <div><strong>RIGHTSWINDOW BROADCAST &amp; LEGAL CLEARANCE PACKET</strong></div>
        <h1>${escapeHtml(issueLabel)} &mdash; ${escapeHtml(launch.name)}</h1>
        <div>Campaign: ${escapeHtml(snapshot.name)} (Revision #${snapshot.revision}${slipDays !== 0 ? `, Simulated Slip ${slipDays > 0 ? `+${slipDays}d` : `${slipDays}d`}` : ''})</div>
        <div>Flight Window: ${escapeHtml(launch.windowStartIso)} to ${escapeHtml(launch.windowEndIso)} &middot; Media Spend: ${escapeHtml(formatUsdExact(launch.mediaBudgetUsd))}</div>
      </div>
      <div class="verdict">${escapeHtml(verdictText)}</div>
    </header>

    <section class="box">
      <h2>Visual Clearance Seal (Offline SVG Receipt)</h2>
      <svg xmlns="http://www.w3.org/2000/svg" width="540" height="58" viewBox="0 0 540 58" role="img" aria-label="Clearance Seal">
        <rect x="1" y="1" width="538" height="56" rx="8" fill="#151921" stroke="#334155" />
        <circle cx="28" cy="29" r="10" fill="${badgeFill}" />
        <text x="48" y="25" fill="#F8FAFC" font-family="sans-serif" font-size="13" font-weight="700">${escapeHtml(issueLabel)} &middot; ${escapeHtml(evaluation.certificate.decision)} &middot; ${escapeHtml(verdictText)}</text>
        <text x="48" y="43" fill="#94A3B8" font-family="monospace" font-size="11">SHA-256: ${escapeHtml(evaluation.certificate.digestSha256.slice(0, 44))}...</text>
      </svg>
    </section>

    <section class="box">
      <h2>4D Territory &times; Channel Clearance Proof Matrix</h2>
      <table>
        <thead>
          <tr>
            <th>Territory</th>
            <th>Channel</th>
            <th>Verdict</th>
            <th>Earliest Expiry</th>
            <th>Headroom</th>
            <th>Slice Budget</th>
          </tr>
        </thead>
        <tbody>${cellsRows}</tbody>
      </table>
    </section>

    <section class="box">
      <h2>Blocking Witness Paths &amp; Clause Findings</h2>
      ${violationsHtml}
    </section>

    ${swapSectionHtml}

    <section class="box">
      <h2>Cryptographic SHA-256 Clearance Certificate (${escapeHtml(evaluation.certificate.version)})</h2>
      <p><strong>Certificate SHA-256 Digest:</strong> <code>${escapeHtml(evaluation.certificate.digestSha256)}</code></p>
      <p><strong>Ledger Head Event Hash:</strong> <code>${escapeHtml(headEventHash)}</code></p>
      <p><strong>Workflow Gate Projection (com.rightswindow.clearance):</strong> <code>launchAllowed=${String(evaluation.workflowGate.launchAllowed)}</code></p>
      <pre>${escapeHtml(evaluation.certificate.canonicalPayload)}</pre>
    </section>
  </main>
</body>
</html>`;

  const safeKey = issueLabel.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
  return {
    filename: `rightswindow-clearance-packet-${safeKey}-rev${snapshot.revision}.html`,
    html,
  };
}

export function triggerClearancePacketDownload(input: ClearancePacketInput): {
  filename: string;
  byteLength: number;
} {
  const { filename, html } = buildPrintableClearancePacketHtml(input);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return {
    filename,
    byteLength: new TextEncoder().encode(html).byteLength,
  };
}
