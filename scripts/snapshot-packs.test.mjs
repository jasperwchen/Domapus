import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cutSnapshotPacks } from '../src/lib/snapshot-packs.ts';
import { isSnapshotPayload, transposeSnapshot } from '../src/lib/snapshot.ts';
import { ZipTable } from '../src/lib/zip-table.ts';

const snapshot = JSON.parse(await readFile('tests/golden/snapshot_50.json', 'utf8'));
snapshot.release_id = 'a'.repeat(64);
const read = (payload) => {
  const wire = JSON.parse(JSON.stringify(payload));
  assert.ok(isSnapshotPayload(wire));
  return transposeSnapshot(wire);
};

test('packs cover the snapshot and round-trip through the browser reader', () => {
  const { core, ...packs } = cutSnapshotPacks(snapshot);
  assert.deepEqual(core.z, snapshot.z);
  assert.deepEqual(core.breaks, snapshot.breaks);
  assert.deepEqual(core.dicts, snapshot.dicts);
  assert.equal(core.release_id, snapshot.release_id);

  const kept = snapshot.f.filter(name => !['f_h12', 'f_sigma', 'f_tier'].includes(name));
  const counts = new Map(core.f.map(name => [name, 1]));
  const starter = read(core);
  let merged = ZipTable.from(starter.header, starter.buffers);

  for (const pack of Object.values(packs).reverse()) {
    assert.equal(pack.release_id, snapshot.release_id);
    assert.equal(pack.n, snapshot.z.length);
    assert.equal('z' in pack, false);
    for (const column of pack.f) counts.set(column, (counts.get(column) ?? 0) + 1);
    const { header, buffers } = read(pack);
    merged = merged.merge(header, buffers);
  }

  assert.deepEqual([...counts.keys()].sort(), kept.sort());
  for (const [name, count] of counts) assert.equal(count, name === 'hs_yoy' ? 3 : 1, name);
  const full = read(snapshot);
  const table = ZipTable.from(full.header, full.buffers);
  for (const zip of snapshot.z) {
    const expected = table.get(zip);
    for (const name of ['f_h12', 'f_sigma', 'f_tier']) delete expected[name];
    assert.deepEqual(merged.get(zip), expected);
  }
});

test('new and duplicate columns fail with the name and where to assign it', () => {
  for (const column of ['new_wire_column', 'msp']) {
    assert.throws(() => cutSnapshotPacks({ ...snapshot, f: [...snapshot.f, column] }),
      new RegExp(column + '.*Assign it once to core, a metric pack, or detail'));
  }
});
