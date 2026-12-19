#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BUILD_DIR = path.join(REPO_ROOT, 'app', 'static', 'rightswindow-ui', 'build');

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

console.log('RightsWindow UI smoke check passed (build artifacts & icons verified).');
