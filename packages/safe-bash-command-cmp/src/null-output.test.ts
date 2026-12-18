import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createDeviceFuseFileSystem, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource } from "safe-bash-contracts";
import { createCmpCommand } from "./index.js";

// Recorded GNU diffutils 3.12 behavior: discarded stdout permits the same
// known-size shortcut as -s, but a byte limit still bounds the comparison.
for (const scenario of [
  { name: "normal null output", options: [], path: "/dev/null", reads: false, exitCode: 1, stderr: "" },
  { name: "verbose null alias", options: ["-l"], path: "/discard", reads: false, exitCode: 1, stderr: "" },
  { name: "limited null output", options: ["-n1"], path: "/dev/null", reads: true, exitCode: 0, stderr: "" },
  { name: "ordinary output", options: [], path: undefined, reads: true, exitCode: 1, stderr: "cmp: EOF on 'left' after byte 1, in line 1\n" },
  { name: "access failure", options: [], path: "/dev/null", reads: false, failure: "access", exitCode: 2, stderr: "cmp: right: Permission denied\n" },
  { name: "open failure", options: [], path: "/dev/null", reads: false, failure: "open", exitCode: 2, stderr: "cmp: right: Input/output error\n" },
]) test(`cmp unequal regular sizes: ${scenario.name}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/left", Buffer.from("a"));
  await writeFuseFile(backing, "/right", Buffer.from("ab"));
  await symlinkFusePath(backing, "/dev/null", "/discard");
  const core = createDeviceFuseFileSystem(backing);
  let references = 0, opens = 0, releases = 0, reads = 0, accesses = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      references++;
      return entry;
    },
    async forget(...args: Parameters<typeof core.forget>) {
      references -= args[1];
      return core.forget(...args);
    },
    async access(...args: Parameters<typeof core.access>) {
      if (++accesses === 2 && scenario.failure === "access") throw new FsError("EACCES");
      return core.access(...args);
    },
    async open(...args: Parameters<typeof core.open>) {
      if (opens === 1 && scenario.failure === "open") throw new FsError("EIO");
      const handle = await core.open(...args);
      opens++;
      return handle;
    },
    async release(...args: Parameters<typeof core.release>) {
      releases++;
      return core.release(...args);
    },
    async read(...args: Parameters<typeof core.read>) {
      reads++;
      assert.ok(scenario.reads, "known unequal sizes must not read or allocate payloads");
      return core.read(...args);
    },
  };
  let stdout = "", stderr = "";
  try {
    const result = await createCmpCommand().execute({
      command: "cmp", args: [...scenario.options, "left", "right"], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      ...(scenario.path === undefined ? {} : { stdoutFile: { path: scenario.path } }),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: scenario.exitCode, stdout: "", stderr: scenario.stderr });
    assert.equal(reads > 0, scenario.reads);
    assert.equal(opens, scenario.failure ? 1 : 2);
    assert.equal(releases, opens);
    assert.equal(references, 0);
  } finally { await core.destroy(); }
});
