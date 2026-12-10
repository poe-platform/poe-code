import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { reconstructPreFuseFixture } from "./fuse-fixture-revision.js";

const receipt = JSON.parse(readFileSync(new URL("./fuse-fixture-revision.json", import.meta.url), "utf8")) as {
  fixtures: { file: string; previousSHA256: string; replacements: { offset: number }[] }[];
};

for (const fixture of receipt.fixtures) {
  test(`FUSE fixture migration preserves authenticated predecessor: ${fixture.file}`, () => {
    const current = readFileSync(new URL(fixture.file, import.meta.url));
    const previous = reconstructPreFuseFixture(fixture.file, current);
    assert.equal(createHash("sha256").update(previous).digest("hex"), fixture.previousSHA256);
    assert.throws(() => reconstructPreFuseFixture(fixture.file, previous));
    for (const offset of [0, current.length - 1, ...fixture.replacements.map(step => step.offset)]) {
      const changed = Buffer.from(current);
      changed[offset] = changed[offset]! ^ 1;
      assert.throws(() => reconstructPreFuseFixture(fixture.file, changed));
    }
    assert.throws(() => reconstructPreFuseFixture("unknown.test.ts", current));
    assert.throws(() => reconstructPreFuseFixture(fixture.file, Buffer.alloc(65537)));
  });
}
