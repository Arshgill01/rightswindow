#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const FORGE_ENV_SCRIPT = path.join(REPO_ROOT, 'scripts', 'forge-env.sh');

function resolveForgeCliRoot() {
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
  for (let i = 0; i < 6; i += 1) {
    const bundlerCommon = path.join(
      dir,
      'node_modules',
      '@forge',
      'bundler',
      'out',
      'config',
      'common.js',
    );
    if (fs.existsSync(bundlerCommon)) {
      return { cliRoot: dir, forgeVersion };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(`Could not locate @forge/bundler inside @forge/cli (${forgeVersion}).`);
}

async function main() {
  const appDir = path.join(REPO_ROOT, 'app');
  const { cliRoot, forgeVersion } = resolveForgeCliRoot();

  const commonConfigUrl = pathToFileURL(
    path.join(cliRoot, 'node_modules', '@forge', 'bundler', 'out', 'config', 'common.js'),
  ).href;
  const bundlerIndexUrl = pathToFileURL(
    path.join(cliRoot, 'node_modules', '@forge', 'bundler', 'out', 'index.js'),
  ).href;

  const { getCommonWebpackConfig } = await import(commonConfigUrl);
  const { getCompiler, handleWebpackCompilationResult } = await import(bundlerIndexUrl);

  const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-bundle-check-'));
  try {
    process.chdir(appDir);
    const webpackConfig = getCommonWebpackConfig({
      appDirectory: appDir,
      entryPoints: [{ name: 'index', path: path.join(appDir, 'src', 'index.ts') }],
      outputDir: tmpOutDir,
      successBanner: 'Bundle check succeeded',
      packageConfig: {},
    });
    webpackConfig.target = 'node18';
    webpackConfig.output.path = tmpOutDir;
    webpackConfig.output.filename = '[name].cjs';
    webpackConfig.name = 'node-runtime';
    webpackConfig.module.rules.push({
      test: /\.m?js$/,
      resolve: { fullySpecified: false },
    });

    const logger = {
      debug() {},
      info() {},
      warn: (msg) => console.warn(msg),
      error: (msg) => console.error(msg),
    };

    const compiler = getCompiler(webpackConfig);
    await new Promise((resolve, reject) => {
      compiler.run((err, stats) => {
        compiler.close(() => {
          try {
            handleWebpackCompilationResult(logger, err, stats);
            if (stats.hasWarnings()) {
              const info = stats.toJson({ warnings: true });
              const msgs = (info.warnings ?? []).map((w) => w.message).join('\n');
              throw new Error(`Forge bundler emitted warnings:\n${msgs}`);
            }
            resolve();
          } catch (bundleErr) {
            reject(bundleErr);
          }
        });
      });
    });

    const emitted = path.join(tmpOutDir, 'index.cjs');
    if (!fs.existsSync(emitted) || fs.statSync(emitted).size === 0) {
      throw new Error('Forge bundler completed but emitted no index.cjs artifact.');
    }

    console.log(
      `Forge bundler check passed (${path.basename(emitted)}: ${fs.statSync(emitted).size} bytes) using @forge/cli@${forgeVersion}.`,
    );
  } finally {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
