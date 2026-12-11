import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

test('all inline browser scripts parse before deployment', () => {
  const scripts = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)];
  assert.ok(scripts.length >= 3, 'expected the app scripts to be present');
  scripts.forEach((match, index) => {
    assert.doesNotThrow(() => new Function(match[1]), `inline script ${index + 1} must parse`);
  });
});

test('employee entry screen is visible on a fresh page load', () => {
  assert.match(html, /<body class="demo-locked">/);
  assert.match(html, /<div id="demo-login">/);
  assert.match(html, /id="demo-continue"/);
  assert.match(html, /body\\.demo-locked main\\{display:none\\}/);
});

test('dashboard value and forecast containers exist', () => {
  assert.match(html, /id="kpis"/);
  assert.match(html, /id="chart"/);
  assert.match(html, /function render\\(\\)/);
  assert.match(html, /function chart\\(f\\)/);
});

test('company uploads use the current category-based inputs', () => {
  assert.match(html, /id="upload-'\+cat\.id\+'"/);
  assert.doesNotMatch(html, /company-file-input/);
});
