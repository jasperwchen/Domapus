import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cutSnapshotPacks } from '../src/lib/snapshot-packs.ts';
import { isSnapshotPayload, transposeSnapshot } from '../src/lib/snapshot.ts';
import { ZipTable } from '../src/lib/zip-table.ts';

const snapshot = JSON.parse(await readFile('tests/golden/snapshot_50.json', 'utf8'));
snapshot.release_id = 'a'.repeat(64);
const omitted = ["f_h12", "f_sigma", "f_tier"];
const read = (payload) => {
  const wire = JSON.parse(JSON.stringify(payload));
  assert.ok(isSnapshotPayload(wire));
  return transposeSnapshot(wire);
};

test('packs cover the snapshot and round-trip through the browser reader', () => {
  const { core, ...packs } = cutSnapshotPacks(snapshot);
  for (const key of ["z", "breaks", "dicts", "release_id"]) assert.deepEqual(core[key], snapshot[key], key);

  const kept = snapshot.f.filter(name => !omitted.includes(name));
  const tableOf = (payload) => {
    const { header, buffers } = read(payload);
    return ZipTable.from(header, buffers);
  };
  let merged = tableOf(core);

  for (const pack of Object.values(packs).reverse()) {
    assert.equal(pack.release_id, snapshot.release_id);
    assert.equal(pack.n, snapshot.z.length);
    assert.equal('z' in pack, false);
    const { header, buffers } = read(pack);
    merged = merged.merge(header, buffers);
  }

  const counts = Map.groupBy([core, ...Object.values(packs)].flatMap((pack) => pack.f), (column) => column);
  assert.deepEqual([...counts.keys()].sort(), kept.sort());
  for (const [name, occurrences] of counts) assert.equal(occurrences.length, name === 'hs_yoy' ? 3 : 1, name);
  const table = tableOf(snapshot);
  for (const zip of snapshot.z) {
    const expected = table.get(zip);
    for (const name of omitted) delete expected[name];
    assert.deepEqual(merged.get(zip), expected);
  }
});

test('new and duplicate columns fail with the name and where to assign it', () => {
  for (const column of ['new_wire_column', 'msp']) {
    assert.throws(() => cutSnapshotPacks({ ...snapshot, f: [...snapshot.f, column] }),
      new RegExp(column + '.*Assign it once to core, a metric pack, or detail'));
  }
});
