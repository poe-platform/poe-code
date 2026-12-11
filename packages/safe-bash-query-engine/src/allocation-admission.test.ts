import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("WRK-17 escaped-fragment byte admission precedes escaped construction", async () => {
  const body = await readFile(new URL("./query-core.ts", import.meta.url), "utf8");
  const before = "reserveFragment(projectedBytes)", after = "fragment += jsonEscape";
  const admission = body.indexOf(before), allocation = body.indexOf(after);
  assert.notEqual(admission, -1, `missing admission marker: ${before}`);
  assert.notEqual(allocation, -1, `missing allocation marker: ${after}`);
  assert.ok(admission < allocation, `${before} must precede ${after}`);
  const mutant = body.replace(before, "__SWAP__").replace(after, before).replace("__SWAP__", after);
  assert.throws(() => {
    const admission = mutant.indexOf(before), allocation = mutant.indexOf(after);
    assert.ok(admission >= 0 && allocation >= 0 && admission < allocation, `${before} must precede ${after}`);
  }, /must precede/u);
});

test("omitted public caps remain unlimited rather than proof thresholds", async () => {
  const query = await readFile(new URL("./query-core.ts", import.meta.url), "utf8");
  assert.match(query, /maxCollectionSize:\s*Infinity/u);
  assert.match(query, /maxOutputBytes:\s*Infinity/u);
});
