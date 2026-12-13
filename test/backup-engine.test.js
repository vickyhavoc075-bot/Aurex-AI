import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { startDatabaseBackup } from '../backup-engine.js';

test('database snapshots retain a valid restore point and restore safely', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurex-backup-test-'));
  const databasePath = path.join(root, 'aurex.sqlite');
  const backupDirectory = path.join(root, 'backups');
  let db;
  let backup;
  try {
    db = new Database(databasePath);
    db.exec('CREATE TABLE finance_test_state (value TEXT NOT NULL)');
    db.prepare('INSERT INTO finance_test_state(value) VALUES(?)').run('snapshot-one');

    backup = startDatabaseBackup(db, {
      databasePath,
      backupDirectory,
      intervalMs: 24 * 60 * 60 * 1000,
      retain: 1
    });
    const first = await backup.runNow();
    assert.equal(first.enabled, true);
    assert.ok(first.latestFile);
    assert.equal(await fs.access(first.latestFile).then(() => true, () => false), true);

    db.prepare('UPDATE finance_test_state SET value=?').run('snapshot-two');
    await new Promise(resolve => setTimeout(resolve, 15));
    const second = await backup.runNow();
    assert.ok(second.latestFile);
    assert.notEqual(second.latestFile, first.latestFile);

    const retained = (await fs.readdir(backupDirectory)).filter(name => /^aurex-.*\.sqlite$/.test(name));
    assert.equal(retained.length, 1, 'retention must keep only the configured newest snapshot');
    assert.equal(retained[0], path.basename(second.latestFile));

    db.close();
    db = null;
    const live = new Database(databasePath);
    live.prepare('UPDATE finance_test_state SET value=?').run('live-uncommitted-state');
    live.close();

    const restore = spawnSync(process.execPath, ['scripts/restore-db.js', second.latestFile], {
      cwd: process.cwd(),
      env: { ...process.env, DB_PATH: databasePath },
      encoding: 'utf8'
    });
    assert.equal(restore.status, 0, restore.stdout + restore.stderr);

    const restored = new Database(databasePath, { readonly: true, fileMustExist: true });
    assert.equal(restored.prepare('SELECT value FROM finance_test_state').get().value, 'snapshot-two');
    assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
    restored.close();

    const files = await fs.readdir(root);
    assert.ok(files.some(name => name.includes('.pre-restore-')), 'restore must preserve the prior live database');
  } finally {
    backup?.stop();
    try { db?.close(); } catch {}
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('in-memory databases explicitly report that file backups are unavailable', async () => {
  const db = new Database(':memory:');
  const backup = startDatabaseBackup(db, { databasePath: ':memory:' });
  try {
    const result = await backup.runNow();
    assert.equal(result.enabled, false);
    assert.match(result.reason, /persistent DB_PATH/i);
  } finally {
    backup.stop();
    db.close();
  }
});
