import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Recorded with Mike Farah yq 4.53.3 and 4.54.3. No native process in tests.
for (const [expression, input, expected] of [
  ["(... | select(is_key)) |= upcase", "a: 1\n", "{\"A\":1}\n"],
  ["(... | select(iskey)) = \"renamed\"", "a: 1\n", "{\"renamed\":1}\n"],
  ["(... | select(is_key)) |= upcase", "a: {b: 2}\n", "{\"A\":{\"B\":2}}\n"],
  ["(... | select(iskey)) = \"renamed\"", "a: {b: 2}\n", "{\"renamed\":{\"renamed\":2}}\n"],
  ["(... | select(is_key and . == \"a\")) |= \"prefix_\" + .", "a: {b: 2}\n", "{\"prefix_a\":{\"b\":2}}\n"],
  ["(... | select(is_key)) |= upcase", "a: [{b: 2}, {c: 3}]\n", "{\"A\":[{\"B\":2},{\"C\":3}]}\n"],
  ["(... | select(iskey)) = \"renamed\"", "a: [{b: 2}, {c: 3}]\n", "{\"renamed\":[{\"renamed\":2},{\"renamed\":3}]}\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= upcase)", "a: [{b: 2}, {c: 3}]\n", "{\"A\":[{\"B\":2},{\"C\":3}]}\n"],
  ["with_entries(.key |= upcase)", "a: [{b: 2}, {c: 3}]\n", "{\"A\":[{\"b\":2},{\"c\":3}]}\n"],
  ["[... | select(is_key) | path]", "a: [{b: 2}, {c: 3}]\n", "[[\"a\"],[\"a\",0,\"b\"],[\"a\",1,\"c\"]]\n"],
  ["(... | select(is_key)) |= upcase", "a: []\nb: {}\n", "{\"A\":[],\"B\":{}}\n"],
  ["(... | select(iskey)) = \"renamed\"", "a: []\nb: {}\n", "{\"renamed\":[],\"renamed\":{}}\n"],
  ["(... | select(is_key)) |= upcase", "base: &b {leaf: one}\ncopy: *b\n", "{\"BASE\":{\"LEAF\":\"one\"},\"COPY\":{\"LEAF\":\"one\"}}\n"],
  ["(... | select(iskey)) = \"renamed\"", "base: &b {leaf: one}\ncopy: *b\n", "{\"renamed\":{\"renamed\":\"one\"},\"renamed\":{\"renamed\":\"one\"}}\n"],
] as const) {
  for (const inplace of [false, true]) {
    test(`recursive key assignment${inplace ? " in place" : ""}: ${expression} on ${JSON.stringify(input)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "", live = 0;
      try {
        await writeFuseFile(fs, "/sample.yml", new TextEncoder().encode(input));
        const result = await createYqCommand().execute({
          command: "yq", ...createCommandArguments([...(inplace ? ["-i"] : []), "-o=json", "-I=0", expression, "sample.yml"]),
          fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
          memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual([result.exitCode, stdout, stderr, live], [0, inplace ? "" : expected, "", 0]);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/sample.yml")), inplace ? expected : input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["sample.yml"]);
      } finally { await fs.destroy(); }
    });
  }
}
