import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { stagePublic } from './stage-public.mjs';

test('staging uses one release, omits inputs, and rejects mixed history', async () => {
  const workspace = process.cwd();
  const snapshot = JSON.parse(await readFile('tests/golden/snapshot_50.json', 'utf8'));
  const parent = tmpdir();
  const root = await mkdtemp(path.join(parent, 'stage-test-'));
  try {
    process.chdir(root);
    await mkdir('public/data/history', { recursive: true });
    const id = 'a'.repeat(64);
    for (const [name, value] of Object.entries({
      'data/manifest.json': JSON.stringify({ release_id: id }),
      'data/zip-data.json': JSON.stringify({ ...snapshot, release_id: id }),
      'data/history/index.json': JSON.stringify({ release_id: id }),
      'data/history/0213.json': '{"zips":{}}',
      'data/zcta-meta.csv': 'input only',
      'Logo.svg': '<svg/>',
    })) await writeFile(`public/${name}`, value);
    await stagePublic('dist');
    const release = `dist/data/releases/${id}`;
    const read = (file) => readFile(file, 'utf8');
    assert.equal(await read(`${release}/history/0213.json`), '{"zips":{}}');
    const core = JSON.parse(await read(`${release}/pack-core.json`));
    assert.equal(core.release_id, id);
    assert.deepEqual(core.z, snapshot.z);
    assert.equal(await read(`${release}/zip-data.json`), await read('public/data/zip-data.json'));
    for (const file of ['zcta-meta.csv', 'history']) {
      await assert.rejects(stat(`dist/data/${file}`), { code: 'ENOENT' });
    }
    await writeFile('public/data/history/index.json', JSON.stringify({ release_id: 'b'.repeat(64) }));
    await assert.rejects(stagePublic('mixed'), /one release/);
    await stagePublic('preview', true);
    assert.equal(await read('preview/Logo.svg'), '<svg/>');
    await assert.rejects(stat('preview/data'), { code: 'ENOENT' });
  } finally {
    process.chdir(workspace);
    if (path.dirname(path.resolve(root)) !== path.resolve(parent)) throw Error('Unexpected test directory');
    await rm(root, { recursive: true, force: true });
  }
});
