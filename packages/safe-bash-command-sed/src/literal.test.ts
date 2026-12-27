import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { BytePattern } from "safe-bash-regex-engine/text/regex";
import { createSedCommand } from "./index.js";

for (const mode of ["file", "stream"] as const) test(`sed avoids per-record regex matching for a parsed ASCII literal: ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("INFO\t/api/log\tINFO\n".repeat(2000));
  await writeFuseFile(fs, "/log", input);
  const matcher = t.mock.method(BytePattern.prototype, "findSyncFastInto");
  const chunks: Buffer[] = [];
  try {
    const result = await createSedCommand().execute({
      command: "sed", args: ["s/INFO/OK/g", ...(mode === "file" ? ["/log"] : [])],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: mode === "file" ? toByteSource("") : { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < input.length; offset += 113) yield input.subarray(offset, offset + 113);
      } },
      stdout: { async write(chunk) { chunks.push(Buffer.from(chunk)); } },
      stderr: { async write(chunk) { assert.fail(Buffer.from(chunk).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from("OK\t/api/log\tOK\n".repeat(2000)));
    assert.equal(matcher.mock.callCount(), 0);
  } finally { await fs.destroy(); }
});

const cases: readonly [string, Buffer, Buffer][] = [
  ["s/INFO/OK/g", Buffer.from("INFO INFO\r\n\nINFO"), Buffer.from("OK OK\r\n\nOK")],
  ["s/INFO/OK/", Buffer.from("INFO INFO\n"), Buffer.from("OK INFO\n")],
  ["s/aa/b/g", Buffer.from("aaaaa\n"), Buffer.from("bba\n")],
  ["s/INFO/OK/g", Buffer.from("no match\n"), Buffer.from("no match\n")],
  ["s#I\\.N/F#OK#g", Buffer.from("I.N/F I.N/F\n"), Buffer.from("OK OK\n")],
  ["s/INFO/$1-$$-$`/g", Buffer.from("INFO\n"), Buffer.from("$1-$$-$`\n")],
  ["s/I\\x4eFO/\\x4fK/g", Buffer.from("INFO\n"), Buffer.from("OK\n")],
  ["s/INFO/\\x26/g", Buffer.from("INFO\n"), Buffer.from("&\n")],
  ["s/INFO/é/g", Buffer.from("éINFO𐀀INFO\n"), Buffer.from("éé𐀀é\n")],
  ["s/INFO/OK/g", Buffer.from([0, 255, 192, 128, 73, 78, 70, 79, 237, 160, 128, 10]), Buffer.from([0, 255, 192, 128, 79, 75, 237, 160, 128, 10])],
  ["s/INFO/OK/g", Buffer.from("x".repeat(4097) + "INFO\n"), Buffer.from("x".repeat(4097) + "OK\n")],
  ["s/INFO/OK/2g", Buffer.from("INFO INFO INFO\n"), Buffer.from("INFO OK OK\n")],
  ["s/INFO/OK/gi", Buffer.from("info INFO\n"), Buffer.from("OK OK\n")],
  ["s/^INFO/OK/g", Buffer.from("INFO INFO\n"), Buffer.from("OK INFO\n")],
  ["s/INFO$/OK/g", Buffer.from("INFO INFO\n"), Buffer.from("INFO OK\n")],
  ["s/INFO/OK/g;p", Buffer.from("INFO\n"), Buffer.from("OK\nOK\n")],
];
for (const mode of ["file", "stream", "resident"] as const) for (const locale of ["C", "C.UTF-8"]) {
  test(`literal substitutions preserve GNU byte results: ${mode}, ${locale}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [script, input, expected] of cases) {
        await writeFuseFile(fs, "/input", input);
        const chunks: Buffer[] = [];
        const result = await createSedCommand().execute({
          command: "sed", args: [script, ...(mode === "file" ? ["/input"] : [])], cwd: "/", env: { LC_ALL: locale }, fs,
          signal: new AbortController().signal,
          stdin: mode === "stream" ? { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < input.length; offset += 3) yield input.subarray(offset, offset + 3);
          } } : toByteSource(input),
          stdout: {
            ...(mode === "resident" ? { writeSync(chunk: Uint8Array) { chunks.push(Buffer.from(chunk)); return true; } } : {}),
            async write(chunk) { chunks.push(Buffer.from(chunk)); },
          },
          stderr: { async write(chunk) { assert.fail(Buffer.from(chunk).toString()); } },
        });
        assert.equal(result.exitCode, 0, script);
        assert.deepEqual(Buffer.concat(chunks), expected, script);
      }
    } finally { await fs.destroy(); }
  });
}

for (const options of [{ maxSteps: 10000 }, { maxBufferBytes: 256 }, { maxPatternInstructions: 16 }]) {
  test(`finite ${Object.keys(options)[0]} retains the regex engine on warm programs`, async t => {
    const fs = createMemoryFuseFileSystem();
    const matcher = t.mock.method(BytePattern.prototype, "findSyncFastInto");
    try {
      for (let run = 0; run < 2; run++) {
        const result = await createSedCommand(options).execute({
          command: "sed", args: ["s/INFO/OK/g"], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource("INFO INFO\n"),
          stdout: { async write(chunk) { assert.equal(Buffer.from(chunk).toString(), "OK OK\n"); } },
          stderr: { async write(chunk) { assert.fail(Buffer.from(chunk).toString()); } },
        });
        assert.equal(result.exitCode, 0);
      }
      assert.ok(matcher.mock.callCount() > 0);
    } finally { await fs.destroy(); }
  });
}
