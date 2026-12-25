import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { removeOriginal } from '../electron/ses-cleanup.js';

const windowsOnly = { skip: process.platform !== 'win32' };

async function fixture(t) {
  const dir = await mkdtemp(path.resolve('tests', '.ses-cleanup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = 'UK100M12.png';
  const filename = path.join(dir, name);
  const bytes = Buffer.from('disposable screenshot');
  await writeFile(filename, bytes);
  const info = await stat(filename, { bigint: true });
  const identity = {
    dir, name, dev: String(info.dev), ino: String(info.ino),
    mtimeMs: Number(info.mtimeNs) / 1e6,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  return { filename, bytes, identity };
}

test('removes only the verified original and treats an absent original as changed', windowsOnly, async (t) => {
  const { filename, identity } = await fixture(t);
  assert.equal(await removeOriginal(identity), 'deleted');
  await assert.rejects(stat(filename), { code: 'ENOENT' });
  assert.equal(await removeOriginal(identity), 'changed');
});

test('rejects a replacement even with the original bytes and expected replacement timestamp', windowsOnly, async (t) => {
  const { filename, bytes, identity } = await fixture(t);
  await rename(filename, filename + '.moved');
  await writeFile(filename, bytes);
  const replacement = await stat(filename, { bigint: true });
  identity.mtimeMs = Number(replacement.mtimeNs) / 1e6;
  assert.equal(await removeOriginal(identity), 'changed');
  assert.deepEqual(await readFile(filename), bytes);
});

test('keeps an original with a different timestamp or hash', windowsOnly, async (t) => {
  const { filename, bytes, identity } = await fixture(t);
  assert.equal(await removeOriginal({ ...identity, mtimeMs: identity.mtimeMs - 1 }), 'changed');
  assert.equal(await removeOriginal({ ...identity, sha256: '0'.repeat(64) }), 'changed');
  assert.deepEqual(await readFile(filename), bytes);
});

test('keeps an original with multiple hard links', windowsOnly, async (t) => {
  const { filename, bytes, identity } = await fixture(t);
  const alias = filename + '.alias';
  try {
    await link(filename, alias);
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'ENOTSUP') throw error;
    t.skip('Hard-link creation is unavailable in this fixture directory');
    return;
  }
  assert.equal(await removeOriginal(identity), 'changed');
  assert.deepEqual(await readFile(filename), bytes);
  assert.deepEqual(await readFile(alias), bytes);
});

test('retries while the original has an open write handle', windowsOnly, async (t) => {
  const { filename, bytes, identity } = await fixture(t);
  const writer = await open(filename, 'r+');
  try {
    assert.equal(await removeOriginal(identity), 'retry');
    assert.deepEqual(await readFile(filename), bytes);
  } finally {
    await writer.close();
  }
  assert.equal(await removeOriginal(identity), 'deleted');
});

test('rejects traversal, alternate data streams, and reserved names', async (t) => {
  const { identity } = await fixture(t);
  for (const name of ['../UK100M12.png', '..\\UK100M12.png', 'data:UK100M12.png', 'NUL.png']) {
    assert.equal(await removeOriginal({ ...identity, name }), 'changed');
  }
});
