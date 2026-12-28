import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { queryObjects } from "node:v8";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createTreeCommand } from "./index.js";

for (const option of ["--du", "--prune"]) for (const matchdirs of [false, true]) test(`tree ${option} retains root-relative paths only for directory matching: ${matchdirs}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/nested/branch", { recursive: true });
  await writeFuseFile(fs, "/d/nested/branch/leaf", new Uint8Array());
  const relativePaths: WeakRef<Uint8Array>[] = [];
  const set = Uint8Array.prototype.set;
  const decoder = new TextDecoder();
  let recording = true;
  Uint8Array.prototype.set = function (source, offset) {
    set.call(this, source, offset);
    if (!recording || (this.length !== 13 && this.length !== 18)) return;
    const text = decoder.decode(this);
    if (text === "nested/branch" || text === "nested/branch/leaf") relativePaths.push(new WeakRef(this));
  };
  let stdout = "", retained: number | undefined;
  try {
    const result = await createTreeCommand().execute({
      command: "tree", args: ["-Ji", "--noreport", option, ...(matchdirs ? ["--matchdirs", "-P", "nested/branch"] : []), "/d"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
        if (!recording || !stdout.includes('"name":"/d"')) return;
        recording = false;
        // End WeakRef's current-job protection before requesting a full census.
        await setImmediate();
        queryObjects(Uint8Array, { format: "count" });
        retained = relativePaths.filter(path => path.deref() !== undefined).length;
      } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(retained, matchdirs ? 2 : 0, "only directory matching needs retained root-relative paths");
    const size = option === "--du" ? { size: 0 } : {};
    assert.deepEqual(JSON.parse(stdout), [{ type: "directory", name: "/d", ...size, contents: [
      { type: "directory", name: "nested", ...size, contents: [
        { type: "directory", name: "branch", ...size, contents: [{ type: "file", name: "leaf", ...size }] },
      ] },
    ] }]);
  } finally {
    Uint8Array.prototype.set = set;
    await fs.destroy();
  }
});
