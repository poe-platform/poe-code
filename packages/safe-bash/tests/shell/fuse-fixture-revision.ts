import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const receipt = readFileSync(new URL("./fuse-fixture-revision.json", import.meta.url));
assert.ok(receipt.length <= 16384);
assert.equal(createHash("sha256").update(receipt).digest("hex"), "c17cbef04ee020026022b770167feb2b0f2adc40b4b386ffd15e53ac876757ea");
const revision = JSON.parse(receipt.toString()) as {
  schemaVersion: number;
  fixtures: {
    file: string;
    previousSHA256: string;
    currentSHA256: string;
    replacements: { offset: number; removed: string; inserted: string }[];
  }[];
};
assert.equal(revision.schemaVersion, 1);
assert.equal(revision.fixtures.length, 8);

// Authenticate the migrated fixture, then reconstruct the exact source used by
// the existing native capture and revision checks. Captured results stay sealed.
export function reconstructPreFuseFixture(file: string, bytes: Uint8Array): Buffer {
  assert.ok(bytes.length <= 65536);
  const fixture = revision.fixtures.find(entry => entry.file === file);
  assert.ok(fixture, "Unknown FUSE fixture revision");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), fixture.currentSHA256);
  assert.ok(fixture.replacements.length > 0 && fixture.replacements.length <= 9);
  let current = Buffer.from(bytes);
  for (const step of [...fixture.replacements].reverse()) {
    const inserted = Buffer.from(step.inserted);
    assert.ok(Number.isSafeInteger(step.offset) && step.offset >= 0 && step.offset <= current.length - inserted.length);
    assert.deepEqual(current.subarray(step.offset, step.offset + inserted.length), inserted);
    current = Buffer.concat([current.subarray(0, step.offset), Buffer.from(step.removed), current.subarray(step.offset + inserted.length)]);
    assert.ok(current.length <= 65536);
  }
  assert.equal(createHash("sha256").update(current).digest("hex"), fixture.previousSHA256);
  return current;
}
