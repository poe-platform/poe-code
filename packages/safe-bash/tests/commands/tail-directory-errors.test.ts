import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { streamCommands } from "../../src/commands/streams.js";
import { fixture, run } from "./helpers.js";

// Recorded GNU 9.10 behavior. GNU 9.4 agrees except that -c1 continues after
// directory errors. Line skipping/open failures remain recoverable in both.
for (const [flag, a, b, fatal] of [
  ["-n+0", "a1\na2\n", "b1\nb2\n", true],
  ["-n+1", "a1\na2\n", "b1\nb2\n", true],
  ["-c+0", "a1\na2\n", "b1\nb2\n", true],
  ["-c+1", "a1\na2\n", "b1\nb2\n", true],
  ["-c+2", "1\na2\n", "1\nb2\n", true],
  ["-c1", "\n", "\n", true],
  ["-n+2", "a2\n", "b2\n", false],
  ["-n1", "a2\n", "b2\n", false],
] as const) {
  test(`tail ${flag} ${fatal ? "stops" : "continues"} after directory read errors`, async () => {
    const fs = await fixture({ a: "a1\na2\n", b: "b1\nb2\n" });
    await mkdirFusePath(fs, "/work/directory");
    for (const earlier of [false, true]) {
      for (const headers of [false, true]) {
        const result = await run("tail", [flag, headers ? "-v" : "-q", ...(earlier ? ["a"] : []), "directory", "b"], { fs, commands: streamCommands() });
        const prefix = earlier ? `${headers ? "==> a <==\n" : ""}${a}` : "";
        const directory = headers ? `${earlier ? "\n" : ""}==> directory <==\n` : "";
        const later = fatal ? "" : `${headers ? "\n==> b <==\n" : ""}${b}`;
        assert.equal(result.stdout, prefix + directory + later);
        assert.match(result.stderr, /^tail: EISDIR: [^\n]*'directory'\n$/);
        assert.equal(result.exitCode, 1);
      }
    }
  });

  test(`tail ${flag} continues after missing or unreadable operands`, async () => {
    const fs = await fixture({ a: "a1\na2\n", denied: "private\n" });
    await setattrFusePath(fs, "/work/denied", { mode: 0 });
    const result = await run("tail", [flag, "-v", "missing", "denied", "a"], { fs, commands: streamCommands() });
    assert.equal(result.stdout, `==> a <==\n${a}`);
    assert.match(result.stderr, /ENOENT/);
    assert.match(result.stderr, /EACCES/);
    assert.equal(result.exitCode, 1);
  });
}
