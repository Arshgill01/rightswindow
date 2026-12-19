#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const APP_DIR = path.join(REPO_ROOT, 'app');
const TESTS_DIR = path.join(APP_DIR, 'tests');

function collectTestFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      results.push(full);
    }
  }
  return results.sort();
}

const testFiles = collectTestFiles(TESTS_DIR);
if (testFiles.length === 0) {
  console.log('No .test.ts files found in app/tests — skipping.');
  process.exit(0);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rightswindow-test-'));
try {
  const tscBin = path.join(APP_DIR, 'node_modules', '.bin', 'tsc');
  const relInputs = testFiles.map((f) => path.relative(APP_DIR, f));
  execFileSync(
    tscBin,
    [
      ...relInputs,
      '--strict',
      '--module',
      'CommonJS',
      '--moduleResolution',
      'node',
      '--target',
      'ES2022',
      '--esModuleInterop',
      '--skipLibCheck',
      '--rootDir',
      APP_DIR,
      '--outDir',
      tmpDir,
    ],
    { cwd: APP_DIR, stdio: 'inherit' },
  );

  const compiledTests = testFiles.map((f) => {
    const rel = path.relative(APP_DIR, f).replace(/\.ts$/, '.js');
    return path.join(tmpDir, rel);
  });

  execFileSync(process.execPath, ['--test', '--test-concurrency=1', ...compiledTests], {
    cwd: APP_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_PATH: path.join(APP_DIR, 'node_modules'),
    },
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
