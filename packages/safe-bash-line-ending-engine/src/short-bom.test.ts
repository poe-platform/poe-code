import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";
import { evalSyncLineEndings } from "./sync.js";

// Recorded with dos2unix/unix2dos 7.5.2: short BOM probes emit no bytes,
// diagnose a read error, and exit 0. The errno-zero text is platform-specific;
// this engine uses the Linux "Success" diagnostic.
for (const direction of ["dos2unix", "unix2dos"] as const) {
  for (const lead of [0xef, 0xff, 0xfe, 0x84]) {
    for (const input of [Uint8Array.of(lead), Uint8Array.of(lead, 0x41)]) {
      test(`${direction} defers short BOM probe ${Buffer.from(input).toString("hex")}`, async t => {
        assert.equal(evalSyncLineEndings(direction, input, []), undefined);
        assert.equal(evalSyncLineEndings(direction, undefined, ["-O", "input"], () => input), undefined);
        assert.equal(evalSyncLineEndings(direction, undefined, ["-q", "input"], () => input,
          () => { assert.fail("BOM fallback must not replace the input file"); }), undefined);
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createLineEndingExecutor(direction, {})({
          command: direction, args: [], fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(Buffer.concat(stdout).length, 0);
        assert.equal(Buffer.concat(stderr).toString(), `${direction}: can not read from input file: Success\n`);
      });
    }
    test(`${direction} retains a complete non-BOM probe beginning with ${lead}`, () => {
      const input = Uint8Array.of(lead, 0x41, 0x42);
      assert.deepEqual(evalSyncLineEndings(direction, input, []), input);
    });
  }
}
