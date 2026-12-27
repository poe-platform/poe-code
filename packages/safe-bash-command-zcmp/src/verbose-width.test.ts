import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type FuseFileSystem, type FuseInode } from "safe-bash-contracts";
import { createZcmpCommand } from "./index.js";

// Recorded GNU gzip 1.12 / diffutils 3.12; no native tool runs in this test.
for (const leftGzip of [false, true]) for (const rightGzip of [false, true]) {
  for (const flags of [["-l"], ["-lb"], ["-l", "-n3"], ["-lb", "-n100"], ["-l", "-n0"], ["-s"]]) {
    test(`zcmp verbose width ${JSON.stringify({ leftGzip, rightGzip, flags })}`, async () => {
      const core = createMemoryFuseFileSystem();
      const stages = new Set<FuseInode>();
      let released = 0, forgotten = 0;
      const fs: FuseFileSystem = { ...core,
        async createAnonymous(...args) {
          const file = await core.createAnonymous!(...args);
          stages.add(file.ino);
          return file;
        },
        async read(ino, fh, offset, size, settings) {
          assert.ok(size <= 65536, "reads remain bounded");
          return core.read(ino, fh, offset, Math.min(size, 7), settings);
        },
        async release(...args) { if (stages.has(args[0])) released++; await core.release(...args); },
        async forget(...args) { if (stages.has(args[0])) forgotten += args[1]; await core.forget(...args); },
      };
      const names = [leftGzip ? "a.gz" : "a", rightGzip ? "b.gz" : "b"];
      const inputs = [leftGzip ? gzipSync("ab\ncd") : Buffer.from("ab\ncd"), rightGzip ? gzipSync("aB\ncD") : Buffer.from("aB\ncD")];
      let stdout = "", stderr = "", live = 0;
      try {
        for (const [index, name] of names.entries()) await writeFuseFile(core, "/" + name, inputs[index]!);
        const result = await createZcmpCommand().execute({
          command: "zcmp", args: [...flags, ...names], fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          memoryBudget: { reserve(n: number) { live += n; return () => { live -= n; }; } },
          stdout: { async write(b: Uint8Array) { stdout += new TextDecoder().decode(b); } },
          stderr: { async write(b: Uint8Array) { stderr += new TextDecoder().decode(b); } },
        });
        const empty = flags.includes("-n0") || flags.includes("-s");
        const short = flags.includes("-n3");
        const width = leftGzip && rightGzip ? short ? 1 : flags.includes("-n100") ? 3 : 19 : 1;
        const suffixes = flags[0] === "-lb" ? [" 142 b    102 B\n", " 144 d    104 D\n"] : [" 142 102\n", " 144 104\n"];
        const expected = empty ? "" : "2".padStart(width) + suffixes[0] + (short ? "" : "5".padStart(width) + suffixes[1]);
        assert.equal(live, 0);
        assert.equal(released, stages.size, "all decoded scratch handles are released");
        assert.equal(forgotten, stages.size, "all decoded scratch files are forgotten");
        for (const [index, name] of names.entries()) assert.deepEqual(await readFuseFile(core, "/" + name), new Uint8Array(inputs[index]!));
        assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: expected, stderr: "", exitCode: flags.includes("-n0") ? 0 : 1 });
      } finally { await fs.destroy(); }
    });
  }
}

for (const { name, args, stdout, stderr = "" } of [
  { name: "uses the longer raw second operand's width", args: ["-l", "a.gz", "raw"], stdout: " 2 142 102\n 5 144 104\n", stderr: "cmp: EOF on '-' after byte 5\n" },
  { name: "uses the longer raw first operand's width", args: ["-l", "raw", "a.gz"], stdout: " 2 102 142\n 5 104 144\n", stderr: "cmp: EOF on '-' after byte 5\n" },
  { name: "uses the inferred raw counterpart's width", args: ["-l", "a.gz"], stdout: " 2 142 102\n 5 144 104\n", stderr: "cmp: EOF on '-' after byte 5\n" },
  { name: "keeps decoded stdin and a file pipe-sized", args: ["-l", "a.gz", "-"], stdout: "                  2 142 102\n                  5 144 104\n" },
  { name: "keeps skipped decoded offsets pipe-sized", args: ["-l", "-i1", "a.gz", "b.gz"], stdout: "                  1 142 102\n                  4 144 104\n" },
  { name: "preserves nested UTF-8 operand paths", args: ["-l", "\ufeffa.gz", "b.gz"], stdout: "                  2 142 102\n                  5 144 104\n" },
]) test(`zcmp ${name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let actualOut = "", actualErr = "";
  try {
    await mkdirFusePath(fs, "/nested");
    for (const name of ["a.gz", "\ufeffa.gz"]) await writeFuseFile(fs, `/nested/${name}`, gzipSync("ab\ncd"));
    await writeFuseFile(fs, "/nested/b.gz", gzipSync("aB\ncD"));
    for (const name of ["a", "raw"]) await writeFuseFile(fs, `/nested/${name}`, Buffer.from("aB\ncD0123456"));
    const result = await createZcmpCommand().execute({
      command: "zcmp", args, fs, cwd: "/nested", env: {},
      signal: new AbortController().signal, stdin: toByteSource(gzipSync("aB\ncD")),
      stdout: { async write(bytes) { actualOut += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { actualErr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ stdout: actualOut, stderr: actualErr, exitCode: result.exitCode }, { stdout, stderr, exitCode: 1 });
  } finally { await fs.destroy(); }
});
