import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run, wrapped } from "./test-helpers.js";

for (const source of ["/patterns", "-"]) {
  for (const chunkSize of [1, 8]) {
    test(`exclusion records trim only trailing ASCII whitespace (${source}, ${chunkSize}-byte chunks)`, async t => {
      const base = createMemoryFuseFileSystem();
      const files = [["a", "aaa"], [" a", "leading"], ["a b", "interior"], ["a\u00a0", "non-ASCII"], [" \t", "whitespace"]] as const;
      const fs = wrapped(base, { async read(ino, fh, offset, size, options) {
        return base.read(ino, fh, offset, Math.min(size, chunkSize), options);
      } });
      try {
        for (const [name, content] of files) await writeFuseFile(base, `/${name}`, Buffer.from(content));
        for (const [pattern, excluded] of [
          ["a", "a"], ["a ", "a"], ["a\t", "a"], ["a\r", "a"],
          ["a\v", "a"], ["a\f", "a"], ["a \t\r\v\f", "a"],
          [" a\t", " a"], ["a b\r", "a b"], ["a\u00a0", "a\u00a0"], [" \t\r", undefined],
        ] as const) {
          for (const ending of ["\n", ""]) {
            await t.test(JSON.stringify(pattern + ending), async () => {
              const input = Buffer.from(pattern + ending), original = Buffer.from(input);
              await writeFuseFile(base, "/patterns", input);
              const stdin = { async *[Symbol.asyncIterator]() {
                assert.equal(source, "-");
                for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
              } };
              const kept = files.filter(([name]) => name !== excluded);
              const total = kept.reduce((sum, [, content]) => sum + Buffer.byteLength(content), 0);
              const stdout = kept.map(([name, content]) => `${Buffer.byteLength(content)}\t${name}\n`).join("") + `${total}\ttotal\n`;
              assert.deepEqual(await run(["-bc", "-X", source, ...files.map(([name]) => name)], {}, { fs, stdin }),
                { exitCode: 0, stdout, stderr: "" });
              assert.deepEqual(input, original);
              assert.deepEqual(Buffer.from(await readFuseFile(base, "/patterns")), original);
              for (const [name, content] of files) assert.deepEqual(Buffer.from(await readFuseFile(base, `/${name}`)), Buffer.from(content));
            });
          }
        }
      } finally { await base.destroy(); }
    });
  }
}

test("literal --exclude patterns retain trailing whitespace", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", Buffer.from("aaa"));
    await writeFuseFile(fs, "/a \t", Buffer.from("space"));
    for (const flags of [["--exclude=a \t"], ["--exclude", "a \t"]]) {
      assert.deepEqual(await run(["-bc", ...flags, "a", "a \t"], {}, { fs }),
        { exitCode: 0, stdout: "3\ta\n3\ttotal\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});
