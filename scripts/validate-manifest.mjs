#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const FORGE_ENV_SCRIPT = path.join(REPO_ROOT, 'scripts', 'forge-env.sh');

function resolveForgeInstallation() {
  const forgeBin = execFileSync(FORGE_ENV_SCRIPT, ['--which'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  const forgeVersion = execFileSync(FORGE_ENV_SCRIPT, ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  const realBin = fs.realpathSync(forgeBin);
  let dir = path.dirname(realBin);
  let manifestEntry = null;
  let manifestPkg = null;

  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, 'node_modules', '@forge', 'manifest', 'out', 'index.js');
    if (fs.existsSync(candidate)) {
      manifestEntry = candidate;
      manifestPkg = path.join(dir, 'node_modules', '@forge', 'manifest', 'package.json');
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (!manifestEntry) {
    throw new Error(
      `Could not locate @forge/manifest inside @forge/cli (${forgeVersion}) starting from ${realBin}`,
    );
  }

  const manifestVersion = manifestPkg
    ? JSON.parse(fs.readFileSync(manifestPkg, 'utf8')).version
    : 'unknown';

  return { manifestEntry, forgeVersion, manifestVersion };
}

function isKnownAppRovoSchemaLagError(err) {
  const msg = String(err?.message ?? '');
  return (
    err?.reference === 'valid-document-required' &&
    msg.includes('app') &&
    msg.includes('additional') &&
    msg.includes('rovo')
  );
}

async function main() {
  const appDir = path.join(REPO_ROOT, 'app');
  const manifestPath = path.join(appDir, 'manifest.yml');
  const { manifestEntry, forgeVersion, manifestVersion } = resolveForgeInstallation();

  process.chdir(appDir);
  const mod = await import(pathToFileURL(manifestEntry).href);
  const processor = new mod.FullValidationProcessor({});
  const result = await processor.process(manifestPath);

  const errors = result.errors ?? [];
  const knownSchemaLagErrors = errors.filter(isKnownAppRovoSchemaLagError);
  const hardErrors = errors.filter((e) => !isKnownAppRovoSchemaLagError(e));

  if (knownSchemaLagErrors.length > 0) {
    console.warn(
      `Note: @forge/manifest@${manifestVersion} (bundled with @forge/cli@${forgeVersion}) does not yet include \`app.rovo\` in its local JSON schema; verify \`app.rovo\` with authenticated \`npm run app:lint\` / \`npm run app:deploy\`.`,
    );
  }

  if (hardErrors.length > 0) {
    console.error(
      `Manifest validation failed (@forge/cli@${forgeVersion}, @forge/manifest@${manifestVersion}):`,
    );
    for (const err of hardErrors) {
      console.error(`  - [${err.reference}] line ${err.line}: ${err.message}`);
    }
    process.exit(1);
  }

  console.log(
    `Manifest validation passed (${manifestPath}) using @forge/cli@${forgeVersion} (@forge/manifest@${manifestVersion}).`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
