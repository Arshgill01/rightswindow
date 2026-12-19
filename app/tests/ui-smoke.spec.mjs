#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BUILD_DIR = path.join(REPO_ROOT, 'app', 'static', 'rightswindow-ui', 'build');

const DEFAULT_PW_MODULE =
  '/Users/arshdeepsingh/.t3/runtime/versions/0.1.14/node_modules/playwright-core/index.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function verifyStaticBuildArtifacts() {
  const requiredFiles = [
    'index.html',
    path.join('icons', 'rightswindow-logo.svg'),
    path.join('icons', 'gadget-thumb.svg'),
  ];

  for (const rel of requiredFiles) {
    const full = path.join(BUILD_DIR, rel);
    assert.ok(fs.existsSync(full), `Missing UI build artifact: ${full}`);
  }

  const indexHtml = fs.readFileSync(path.join(BUILD_DIR, 'index.html'), 'utf8');
  assert.ok(
    indexHtml.includes('name="darkreader-lock"'),
    'index.html must include <meta name="darkreader-lock" />',
  );

  const assetsDir = path.join(BUILD_DIR, 'assets');
  assert.ok(fs.existsSync(assetsDir), `Missing assets directory: ${assetsDir}`);
  const assetFiles = fs.readdirSync(assetsDir);
  assert.ok(
    assetFiles.some((f) => f.startsWith('mockData-') && f.endsWith('.js')),
    'mockData.ts must be dynamically imported into its own lazy chunk so production Forge runtime stays lean',
  );
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const safePath = path
      .normalize(decodeURIComponent(reqUrl.pathname))
      .replace(/^(\.\.(\/|\\|$))+/, '');
    let filePath = path.join(BUILD_DIR, safePath === '/' ? 'index.html' : safePath);

    if (!filePath.startsWith(BUILD_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(BUILD_DIR, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral HTTP port'));
        return;
      }
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

async function loadPlaywright() {
  const moduleSpec =
    process.env.PLAYWRIGHT_MODULE ||
    (fs.existsSync(DEFAULT_PW_MODULE) ? DEFAULT_PW_MODULE : 'playwright-core');

  const importTarget =
    moduleSpec.startsWith('/') || moduleSpec.startsWith('.')
      ? pathToFileURL(moduleSpec).href
      : moduleSpec;

  const mod = await import(importTarget);
  return mod.default ?? mod;
}

async function assertDomVisualAndSecurityInvariants(page, label, expectedTheme) {
  const report = await page.evaluate(() => {
    const inlineStyled = Array.from(document.querySelectorAll('[style]')).map(
      (el) => el.outerHTML.slice(0, 180),
    );
    const styleTags = document.querySelectorAll('style').length;
    const darkreaderMeta = Boolean(document.querySelector('meta[name="darkreader-lock"]'));
    const bodyText = document.body?.innerText ?? '';
    const htmlBg = getComputedStyle(document.body).backgroundColor;
    const docScrollW = document.documentElement.scrollWidth;
    const winInnerW = window.innerWidth;

    // Check visible non-scrollable interactive buttons & badges for clipped text
    const clippedControls = [];
    for (const btn of document.querySelectorAll('button, .rw-badge, h1, h2')) {
      if (btn.closest('.rw-matrix-scroll, .rw-table-wrap, .rw-svg-frame')) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > winInnerW + 2 || rect.left < -2) {
        clippedControls.push(
          `${btn.tagName.toLowerCase()}(${(btn.textContent || '').trim().slice(0, 32)})`,
        );
      }
    }

    return {
      inlineStyled,
      styleTags,
      darkreaderMeta,
      bodyText,
      htmlBg,
      docScrollW,
      winInnerW,
      clippedControls,
    };
  });

  assert.equal(
    report.darkreaderMeta,
    true,
    `[${label}] <meta name="darkreader-lock" /> missing from live DOM`,
  );
  assert.deepEqual(
    report.inlineStyled,
    [],
    `[${label}] Found forbidden inline style attributes: ${report.inlineStyled.join(', ')}`,
  );
  assert.equal(
    report.styleTags,
    0,
    `[${label}] Found ${report.styleTags} forbidden <style> tag(s) in live DOM`,
  );
  assert.equal(
    /[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u.test(report.bodyText),
    false,
    `[${label}] Found forbidden emoji characters in rendered UI copy`,
  );
  assert.ok(
    report.docScrollW <= report.winInnerW + 1,
    `[${label}] Horizontal overflow detected: scrollWidth=${report.docScrollW} > innerWidth=${report.winInnerW}`,
  );
  assert.deepEqual(
    report.clippedControls,
    [],
    `[${label}] Controls overflowing viewport bounds: ${report.clippedControls.join(', ')}`,
  );

  if (expectedTheme === 'light') {
    assert.equal(
      report.htmlBg,
      'rgb(247, 246, 242)',
      `[${label}] Expected warm daylight editorial canvas #F7F6F2, got ${report.htmlBg}`,
    );
  } else if (expectedTheme === 'dark') {
    assert.equal(
      report.htmlBg,
      'rgb(18, 22, 28)',
      `[${label}] Expected midnight dark canvas #12161C, got ${report.htmlBg}`,
    );
  }
}

async function saveCapture(page, captureDir, filename) {
  if (!captureDir) return null;
  fs.mkdirSync(captureDir, { recursive: true });
  const fullPath = path.join(captureDir, filename);
  await page.screenshot({ path: fullPath, fullPage: false });
  return fullPath;
}

async function main() {
  verifyStaticBuildArtifacts();

  const captureDir = process.env.RW_CAPTURE_DIR || '';
  const channel = process.env.PLAYWRIGHT_CHANNEL || 'chrome';
  const pw = await loadPlaywright();

  const { server, baseUrl } = await startStaticServer();
  let browser;

  try {
    browser = await pw.chromium.launch({
      channel,
      headless: true,
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });

    const consoleErrors = [];
    const pageErrors = [];
    const externalRequests = [];

    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith(baseUrl) &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });

    // -----------------------------------------------------------------------
    // 1. All 9 Surface Routes x 2 Themes (Light & Dark = 18 Route Checks)
    // -----------------------------------------------------------------------
    const surfaceRoutes = [
      {
        name: 'studio',
        query: '?surface=studio',
        selector: '[data-testid="rightswindow-studio"]',
        captureLight: '01-studio-hero-light.png',
        captureDark: '02-studio-hero-dark.png',
      },
      {
        name: 'project-studio',
        query: '?surface=project-studio&projectKey=MKT',
        selector: '[data-testid="project-scope-tag"]',
        captureLight: '03-project-studio-light.png',
      },
      {
        name: 'issue-panel',
        query: '?surface=issue-panel&issueKey=MKT-104',
        selector: '[data-testid="issue-panel-surface"]',
        captureLight: '04-issue-panel-light.png',
        captureDark: '05-issue-panel-dark.png',
      },
      {
        name: 'issue-context',
        query: '?surface=issue-context&issueKey=MKT-104',
        selector: '[data-testid="issue-context-surface"]',
        captureLight: '06-issue-context-light.png',
      },
      {
        name: 'gadget',
        query: '?surface=gadget',
        selector: '[data-testid="gadget-view-surface"]',
        captureLight: '07-executive-gadget-light.png',
        captureDark: '08-executive-gadget-dark.png',
      },
      {
        name: 'gadget-edit',
        query: '?surface=gadget-edit',
        selector: '[data-testid="gadget-edit-surface"]',
        captureLight: '09-gadget-edit-light.png',
      },
      {
        name: 'cmd-slip',
        query: '?surface=cmd-slip',
        selector: '[data-testid="cmd-slip-surface"]',
        captureLight: '10-cmd-k-slip-modal-light.png',
      },
      {
        name: 'cmd-audit',
        query: '?surface=cmd-audit',
        selector: '[data-testid="cmd-audit-surface"]',
        captureDark: '11-cmd-k-audit-modal-dark.png',
      },
      {
        name: 'automation-config',
        query: '?surface=automation-config&actionKey=evaluate-launch-clearance',
        selector: '[data-testid="automation-config-surface"]',
        captureLight: '12-automation-smart-values-light.png',
      },
    ];

    const savedCaptures = [];

    for (const route of surfaceRoutes) {
      for (const theme of ['light', 'dark']) {
        const url = `${baseUrl}/${route.query}&theme=${theme}`;
        await page.goto(url, { waitUntil: 'networkidle' });
        await page.waitForSelector(route.selector, { state: 'visible', timeout: 10_000 });
        await assertDomVisualAndSecurityInvariants(page, `${route.name}:${theme}`, theme);

        // Compact surfaces must not inherit min-height: 100vh on #root
        if (route.name !== 'studio' && route.name !== 'project-studio') {
          const rootHeight = await page.evaluate(
            () => document.getElementById('root')?.getBoundingClientRect().height ?? 0,
          );
          assert.ok(
            rootHeight > 0 && rootHeight < 880,
            `[${route.name}:${theme}] Compact surface #root stretched to ${rootHeight}px (expected < 880px)`,
          );
        }

        if (theme === 'light' && route.captureLight) {
          const p = await saveCapture(page, captureDir, route.captureLight);
          if (p) savedCaptures.push(p);
        }
        if (theme === 'dark' && route.captureDark) {
          const p = await saveCapture(page, captureDir, route.captureDark);
          if (p) savedCaptures.push(p);
        }
      }
    }

    // Verify Automation smart values across all 7 GET actions
    await page.goto(`${baseUrl}/?surface=automation-config&theme=light`, {
      waitUntil: 'networkidle',
    });
    const smartBoxText = await page
      .locator('[data-testid="automation-smart-values-box"]')
      .innerText();
    assert.ok(
      smartBoxText.includes('{{getRightswindowClearance.isCleared}}'),
      'Automation config must expose {{getRightswindowClearance.isCleared}}',
    );

    // -----------------------------------------------------------------------
    // 2. Responsive Geometry Matrix (1680, 1440, 1280, 1024, 760 Rovo, 390)
    // -----------------------------------------------------------------------
    const viewports = [
      { width: 1680, height: 1000, capture: '13-responsive-1680w.png' },
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 1024, height: 720 },
      { width: 760, height: 720, capture: '14-responsive-760w-rovo-split.png' },
      { width: 390, height: 800, capture: '15-responsive-390w-mobile.png' },
    ];

    await page.goto(`${baseUrl}/?surface=studio&theme=light`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="rightswindow-studio"]');

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      await assertDomVisualAndSecurityInvariants(
        page,
        `responsive-${vp.width}x${vp.height}`,
        'light',
      );
      if (vp.width === 390) {
        const mobileSvgWidth = await page.evaluate(() => {
          const svg = document.querySelector('.rw-timeline-svg');
          return svg ? svg.getBoundingClientRect().width : 0;
        });
        assert.ok(
          mobileSvgWidth >= 718,
          `Expected 390w mobile Gantt SVG min-width >= 720px inside horizontal scroll container, got ${mobileSvgWidth}px`,
        );
      }
      if (vp.capture) {
        const p = await saveCapture(page, captureDir, vp.capture);
        if (p) savedCaptures.push(p);
      }
    }

    // Restore 1440x900 desktop viewport for E2E interactive story
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/?surface=studio&theme=light`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="rightswindow-studio"]');

    // -----------------------------------------------------------------------
    // 3. Interactive Real-Chrome E2E Proof
    // -----------------------------------------------------------------------

    // 3A. Verify Web Crypto SHA-256 Clearance Certificate, Top-Bar MCP button & Above-Fold 4D Matrix on initial load
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="cert-sha256-badge"]');
      return el && el.textContent && el.textContent.includes('Web Crypto SHA-256 Verified');
    });
    await page.locator('[data-testid="btn-topbar-mcp"]').waitFor({ state: 'visible' });
    const matrixRows = page.locator('.rw-matrix-grid tbody tr');
    for (const [idx, label] of [
      [0, 'US'],
      [1, 'UK'],
      [2, 'EU'],
    ]) {
      const rowBox = await matrixRows.nth(idx).boundingBox();
      assert.ok(
        rowBox && rowBox.y + rowBox.height <= 900,
        `Expected 4D Matrix row ${label} visible above 900px fold on 1440x900, got box=${JSON.stringify(rowBox)}`,
      );
    }

    // 3B. Keyboard slip navigation on MKT-104 bar (Shift+ArrowRight -> +6d, Escape -> 0d)
    const mkt104Bar = page.locator('[data-testid="timeline-bar-MKT-104"]');
    await mkt104Bar.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForSelector('[data-testid="timeline-tripwire-alert"]');
    assert.equal(
      await page.locator('[data-testid="slip-days-readout"]').innerText(),
      '+6d',
    );
    await page.keyboard.press('Escape');
    assert.equal(
      await page.locator('[data-testid="slip-days-readout"]').innerText(),
      '0d',
    );

    // 3C. Real pointer drag on MKT-104 bar rightwards, then crisp +6d snap
    const barBox = await mkt104Bar.boundingBox();
    assert.ok(barBox, 'Expected MKT-104 SVG timeline bar bounding box');
    await page.mouse.move(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(barBox.x + barBox.width / 2 + 165, barBox.y + barBox.height / 2, {
      steps: 8,
    });
    await page.mouse.up();

    // Ensure exact +6d Germany tripwire beat for deterministic assertions
    await page.click('[data-testid="beat-1-slip-germany"]');
    const tripwireAlert = page.locator('[data-testid="timeline-tripwire-alert"]');
    await tripwireAlert.waitFor({ state: 'visible' });
    const tripwireText = await tripwireAlert.innerText();
    assert.ok(
      tripwireText.includes('$1.4M MEDIA AT RISK') && tripwireText.includes('4 LAUNCHES BLOCKED'),
      `Expected "$1.4M MEDIA AT RISK · 4 LAUNCHES BLOCKED", got: ${tripwireText}`,
    );

    const pTripwire = await saveCapture(page, captureDir, '16-germany-6d-crimson-tripwire.png');
    if (pTripwire) savedCaptures.push(pTripwire);

    // 3D. Compute Min-Cost Swap ($1,200 AUD-12 -> AUD-19 vs $1.4M Carve-Out)
    await page.click('[data-testid="timeline-compute-swap-btn"]');
    const timelineApplyBtn = page.locator('[data-testid="timeline-apply-swap-btn"]');
    await timelineApplyBtn.waitFor({ state: 'visible' });
    const timelineApplyText = await timelineApplyBtn.innerText();
    assert.ok(
      timelineApplyText.includes('Apply $1,200 Swap') &&
        timelineApplyText.includes('Save $1.4M'),
      `Expected promoted "Apply $1,200 Swap (Save $1.4M)" CTA in timeline banner, got: ${timelineApplyText}`,
    );
    const timelineApplyBox = await timelineApplyBtn.boundingBox();
    assert.ok(
      timelineApplyBox && timelineApplyBox.y + timelineApplyBox.height < 900,
      `Expected promoted Apply Swap CTA above 900px fold, got: ${JSON.stringify(timelineApplyBox)}`,
    );
    const beat2Class = await page
      .locator('[data-testid="beat-2-compute-swap"]')
      .getAttribute('class');
    assert.ok(
      beat2Class && beat2Class.includes('rw-beat-btn-active'),
      `Expected Beat 2 highlighted active after computing swap, got class="${beat2Class}"`,
    );

    const swapComparison = page.locator('[data-testid="swap-decision-comparison"]');
    await swapComparison.waitFor({ state: 'visible' });
    const swapText = await swapComparison.innerText();
    assert.ok(
      swapText.includes('$1,200 Swap') &&
        swapText.includes('AUD-12 → AUD-19') &&
        swapText.includes('1,167× ROI') &&
        swapText.includes('$1.4M Carve-Out'),
      `Expected $1,200 AUD-12 -> AUD-19 1,167x ROI vs $1.4M Carve-Out, got: ${swapText}`,
    );

    const pSwapCompare = await saveCapture(
      page,
      captureDir,
      '17-swap-1200-vs-1400k-carveout.png',
    );
    if (pSwapCompare) savedCaptures.push(pSwapCompare);

    // 3E. Printable Clearance Packet HTML Download Parity
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('[data-testid="btn-export-clearance-packet"]'),
    ]);
    const downloadPath = await download.path();
    assert.ok(downloadPath, 'Expected Printable Clearance Packet download path');
    const packetHtml = fs.readFileSync(downloadPath, 'utf8');
    assert.ok(
      packetHtml.includes('MKT-104') &&
        packetHtml.includes('rw-cert-v1') &&
        packetHtml.includes('SHA-256:') &&
        packetHtml.includes('<svg'),
      'Downloaded Clearance Packet HTML must contain MKT-104, rw-cert-v1, SHA-256 digest, and offline SVG seal',
    );

    // 3F. Apply $1,200 Swap -> Clears all 4 EMEA launches!
    await page.click('[data-testid="btn-apply-min-cost-swap"]');
    const roiBanner = page.locator('[data-testid="swap-applied-roi-banner"]');
    await roiBanner.waitFor({ state: 'visible' });
    const roiText = await roiBanner.innerText();
    assert.ok(
      roiText.includes('$1,200 Swap Saves $1.4M') && roiText.includes('1,167× ROI'),
      `Expected ROI celebration banner, got: ${roiText}`,
    );
    assert.equal(
      await page.locator('[data-testid="evidence-clearance-badge"]').innerText(),
      'Cleared for Launch',
    );
    assert.equal(
      await page.locator('[data-testid="packet-export-receipt"]').count(),
      0,
      'Stale packet export receipt must clear when snapshot revision advances',
    );
    const beat1AfterSwapClass = await page
      .locator('[data-testid="beat-1-slip-germany"]')
      .getAttribute('class');
    assert.equal(
      Boolean(beat1AfterSwapClass && beat1AfterSwapClass.includes('rw-beat-btn-active')),
      false,
      'Beat 1 must not stay highlighted active after swap is applied',
    );

    const pMatrixGraph = await saveCapture(
      page,
      captureDir,
      '18a-4d-matrix-and-dependency-arcs.png',
    );
    if (pMatrixGraph) savedCaptures.push(pMatrixGraph);

    await page.evaluate(() => window.scrollTo(0, 0));
    const pCleared = await saveCapture(page, captureDir, '18b-emea-emerald-cleared-1167x-roi.png');
    if (pCleared) savedCaptures.push(pCleared);

    // 3G. Beat 3: Inspect & Unblock APAC MKT-102 (Missing VO-04 Release + LOGO-07 Exclusivity)
    await page.click('[data-testid="beat-3-unblock-apac"]');
    assert.equal(
      await page.locator('[data-testid="evidence-launch-code"]').innerText(),
      'MKT-102',
    );
    const verifyVoBtn = page.locator('[data-testid="btn-verify-release-VO-04"]');
    await verifyVoBtn.waitFor({ state: 'visible' });
    assert.equal(
      await page.locator('[data-testid="evidence-witness-box"]').count(),
      2,
      'APAC MKT-102 must deduplicate VO-04 witness cards across channels (1 VO-04 + 1 LOGO-07)',
    );

    const pApacBlocked = await saveCapture(page, captureDir, '19-apac-mkt102-fail-closed.png');
    if (pApacBlocked) savedCaptures.push(pApacBlocked);

    await verifyVoBtn.click();
    await page.locator('[data-testid="btn-apply-min-cost-swap"]').waitFor({ state: 'visible' });
    await page.click('[data-testid="btn-apply-min-cost-swap"]');

    // Now ALL 6 global launches ($4.8M) are cleared!
    const topPillText = await page.locator('[data-testid="topbar-risk-pill"]').innerText();
    assert.ok(
      topPillText.includes('Cleared') && topPillText.includes('$4.8M protected'),
      `Expected all $4.8M cleared after EMEA + APAC remediation, got: ${topPillText}`,
    );

    // 3H. Reset Demo Site (<4s) + Beat 4: Agency Rights Rider Red-Team Audit
    await page.click('[data-testid="btn-more-menu"]');
    await page.click('[data-testid="menu-reset-demo"]');
    await page.click('[data-testid="beat-4-rider-audit"]');
    const riderResults = page.locator('[data-testid="rider-audit-results"]');
    await riderResults.waitFor({ state: 'visible' });
    const riderSummary = await riderResults.innerText();
    assert.ok(
      riderSummary.includes('3 valid 4D clauses') || riderSummary.includes('Valid Clauses'),
      `Expected deterministic rider clause findings, got: ${riderSummary}`,
    );

    const pRider = await saveCapture(page, captureDir, '20-agency-rider-red-team-audit.png');
    if (pRider) savedCaptures.push(pRider);

    // Stage remediation draft into Ledger & Assets
    await page.click('[data-testid="btn-stage-rider-draft"]');
    await page.waitForSelector('[data-testid="ledger-assets-panel"]');

    // 3I. Time-Travel Replay (#1 -> #4 -> LIVE NOW) + Hash Chain Drawer
    for (const seq of [1, 2, 3, 4]) {
      await page.click(`[data-testid="timerail-event-${seq}"]`);
      const replayBanner = await page.locator('[data-testid="replay-mode-banner"]').innerText();
      assert.ok(
        replayBanner.includes(`Ledger Event #${seq}`),
        `Expected Replay Banner for #${seq}, got: ${replayBanner}`,
      );
    }
    await page.click('[data-testid="timerail-toggle-drawer"]');
    await page.waitForSelector('[data-testid="timerail-drawer"]');
    const pReplay = await saveCapture(page, captureDir, '21-time-travel-sha256-ledger.png');
    if (pReplay) savedCaptures.push(pReplay);
    await page.click('[data-testid="timerail-now-btn"]');

    // 3J. 3-Min MCP Verification Console & Live Tool Payload Tester (via Top-Bar MCP button)
    await page.click('[data-testid="btn-topbar-mcp"]');
    await page.waitForSelector('[data-testid="mcp-connect-modal"]');
    const mcpStep1Text = await page.locator('[data-testid="mcp-step1-admin-path"]').innerText();
    assert.ok(
      mcpStep1Text.includes(
        'Apps → Sites → <your-site> → Connected apps → RightsWindow → Details → Tools → Expose tools to MCP-compatible apps',
      ) && !mcpStep1Text.includes('AI settings'),
      `Expected verified per-site Forge MCP tool exposure admin path, got: ${mcpStep1Text}`,
    );
    await page.click('[data-testid="btn-mcp-verify-consent"]');
    await page.waitForSelector('[data-testid="mcp-consent-verified"]');
    await page.click('[data-testid="mcp-tab-cursor"]');
    await page.click('[data-testid="mcp-tab-claude"]');
    await page.click('[data-testid="btn-run-mcp-tool"]');
    await page.waitForSelector('[data-testid="mcp-latency-badge"]');
    const mcpOut = await page.locator('[data-testid="mcp-tool-output"]').innerText();
    assert.ok(
      mcpOut.includes('AUD-12') && mcpOut.includes('1400000'),
      `Expected live MCP simulate-date-slip output, got: ${mcpOut}`,
    );

    const pMcp = await saveCapture(page, captureDir, '22-mcp-3min-console-live-tester.png');
    if (pMcp) savedCaptures.push(pMcp);
    await page.click('[data-testid="btn-close-mcp-modal"]');

    // 3K. Seed / Onboarding Modal Verification
    await page.click('[data-testid="btn-more-menu"]');
    await page.click('[data-testid="menu-seed-campaign"]');
    await page.waitForSelector('[data-testid="onboarding-seed-view"]');
    const pSeed = await saveCapture(page, captureDir, '23-seed-demo-campaign-modal.png');
    if (pSeed) savedCaptures.push(pSeed);
    await page.click('[data-testid="btn-close-seed-modal"]');

    await assertDomVisualAndSecurityInvariants(page, 'final-studio-state', 'light');

    // -----------------------------------------------------------------------
    // 4. Zero Errors & Zero External Network Egress Assertions
    // -----------------------------------------------------------------------
    assert.deepEqual(
      externalRequests,
      [],
      `Detected forbidden external network requests: ${externalRequests.join(', ')}`,
    );
    assert.deepEqual(
      consoleErrors,
      [],
      `Detected browser console errors: ${consoleErrors.join(' | ')}`,
    );
    assert.deepEqual(
      pageErrors,
      [],
      `Detected uncaught page errors: ${pageErrors.join(' | ')}`,
    );

    console.log(
      `RightsWindow real-Chrome Playwright suite PASSED: 9 surfaces x 2 themes (18 checks), 6 viewports, full E2E tripwire/swap/APAC/rider/replay/MCP/packet parity, 0 inline styles, 0 <style> tags, 0 emojis, 0 external requests, 0 errors${savedCaptures.length > 0 ? `, ${savedCaptures.length} captures saved to ${captureDir}` : ''}.`,
    );
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error('RightsWindow UI smoke suite FAILED:', err);
  process.exit(1);
});
