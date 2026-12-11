import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { directory, root } from "./structured-stress/jq-42-independent-review/common.mjs";
import { loadEvidence, manifestSha256 } from "./structured-stress/jq-42-independent-review/evidence.mjs";

test("review evidence loads without historical Git objects", t => {
  const spawn = t.mock.method(childProcess, "spawnSync", () => {
    throw new Error("historical Git objects are unavailable");
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.equal(loadEvidence().vectors.length, 256);
  assert.equal(spawn.mock.callCount(), 0);
});

test("review evidence rejects changed manifest and historical fixture bytes", t => {
  const manifestPath = join(directory, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const fixtures = [
    { path: manifestPath, sha256: manifestSha256 },
    ...[manifest.audit, manifest.handoff, ...manifest.cohorts].map((item: { path: string; sha256: string }) => ({ ...item, path: join(root, item.path) }))
  ];
  const readFileSync = fs.readFileSync;
  let changedPath: string;
  t.mock.method(fs, "readFileSync", (path: fs.PathOrFileDescriptor) => {
    const bytes = readFileSync(path);
    return path === changedPath ? Buffer.concat([bytes, Buffer.from(" ")]) : bytes;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  for (const fixture of fixtures) {
    changedPath = fixture.path;
    assert.throws(() => loadEvidence(), { code: "ERR_ASSERTION", expected: fixture.sha256 }, changedPath);
  }
});
