import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, records, settings } from "./stream-format/shared.js";

for (const fixture of [
  { name: "NUL records across chunks", delimiter: 0, chunks: ["\0ab\n", "cd\0\0x"], expected: [["", true], ["ab\ncd", true], ["", true], ["x", false]], maxRecordBytes: 5, exitCode: 0 },
  { name: "default newline records", delimiter: undefined, chunks: ["ab\0", "cd\nx"], expected: [["ab\0cd", true], ["x", false]], maxRecordBytes: 5, exitCode: 0 },
  { name: "NUL record limit across chunks", delimiter: 0, chunks: ["ab\n", "cd\0"], expected: [], maxRecordBytes: 4, exitCode: 1 },
  { name: "NUL record limit within a chunk", delimiter: 0, chunks: ["ab\ncd\0"], expected: [], maxRecordBytes: 4, exitCode: 1 },
]) {
  test(`stream-format ${fixture.name}`, async () => {
    const found: [string, boolean][] = [];
    let stderr = "";
    let chunkEnds = 0;
    const result = await command("rev", settings({ limits: { maxRecordBytes: fixture.maxRecordBytes } }), async session => {
      const source = { async *[Symbol.asyncIterator]() {
        for (const chunk of fixture.chunks) yield new TextEncoder().encode(chunk);
      } };
      for await (const record of records(source, session, async () => { chunkEnds++; }, fixture.delimiter)) {
        found.push([new TextDecoder().decode(record.bytes), record.terminated]);
      }
    }).execute({
      command: "rev", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, fixture.exitCode, stderr);
    assert.deepEqual(found, fixture.expected);
    if (fixture.exitCode === 0) {
      assert.equal(stderr, "");
      assert.equal(chunkEnds, fixture.chunks.length);
    } else assert.match(stderr, /record limit exceeded/u);
  });
}
