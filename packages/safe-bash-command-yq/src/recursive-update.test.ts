import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Key-rename fixtures recorded with Mike Farah yq 4.53.3 and 4.55.1;
// metadata and other recursive updates recorded with 4.53.3.
for (const [expression, input, expected] of [
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "a: 1\nb: {c: 2}\n", "P_a: 1\nP_b: {P_c: 2}\n"],
  ["with_entries(.key |= \"P_\" + .)", "a: 1\nb: {c: 2}\n", "P_a: 1\nP_b: {c: 2}\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "a: {b: {c: 1}}\n", "P_a: {P_b: {P_c: 1}}\n"],
  ["with_entries(.key |= \"P_\" + .)", "a: {b: {c: 1}}\n", "P_a: {b: {c: 1}}\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "items:\n  - {name: one, settings: {port: 80}}\n", "P_items:\n  - {P_name: one, P_settings: {P_port: 80}}\n"],
  ["with_entries(.key |= \"P_\" + .)", "items:\n  - {name: one, settings: {port: 80}}\n", "P_items:\n  - {name: one, settings: {port: 80}}\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "a: 1\nb: 2\n", "P_a: 1\nP_b: 2\n"],
  ["with_entries(.key |= \"P_\" + .)", "a: 1\nb: 2\n", "P_a: 1\nP_b: 2\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "{}\n", "{}\n"],
  ["with_entries(.key |= \"P_\" + .)", "{}\n", "{}\n"],
  [".a.b |= with_entries(.key |= \"P_\" + .)", "a: {b: {c: 1}}\n", "a: {b: {P_c: 1}}\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "# document\na: # branch\n  b: 'one' # leaf\n  c: true\n  d: null\n  e: 3.40\n", "# document\nP_a: # branch\n  P_b: 'one' # leaf\n  P_c: true\n  P_d: null\n  P_e: 3.40\n"],
  ["(.. | select(tag == \"!!map\")) |= with_entries(.key |= \"P_\" + .)", "a: &node {b: 'one'}\nc: *node\n", "P_a: &node {P_b: 'one'}\nP_c: *node\n"],
  [".. |= [.]", "a: {b: 1}\n", "- a:\n    - {b: [1]}\n"],
  ["(.. | select(tag == \"!!map\")) |= (to_entries | from_entries)", "a: {b: {c: 1}}\n", "a: {b: {c: 1}}\n"],
  // Direct key assignments and metadata recorded with Mike Farah yq 4.53.3.
  ["(... | select(is_key)) |= upcase", "# document\na: # branch\n  'b': 'one' # leaf\n  c: true\n  d: null\n  e: 3.40\n", "# document\nA: # branch\n  'B': 'one' # leaf\n  C: true\n  D: null\n  E: 3.40\n"],
  ["(... | select(iskey)) = \"renamed\"", "# heading\n'a': 1 # line\n", "# heading\n'renamed': 1 # line\n"],
  ["(... | select(is_key)) |= upcase", "base: &b {leaf: 'one'}\ncopy: *b\n", "BASE: &b {LEAF: 'one'}\nCOPY: *b\n"],
  ["(... | select(is_key)) += \"_suffix\"", "a: {b: 2}\n", "a_suffix: {b_suffix: 2}\n"],
  ["(... | select(is_key)) |= upcase | [... | select(is_key) | path]", "a: {b: 2}\n", "- - A\n- - A\n  - B\n"],
] as const) {
  for (const inplace of [false, true]) {
    test(`recursive update${inplace ? " in place" : ""}: ${expression} on ${JSON.stringify(input)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "", live = 0;
      try {
        await writeFuseFile(fs, "/sample.yml", new TextEncoder().encode(input));
        const result = await createYqCommand().execute({
          command: "yq", ...createCommandArguments([...(inplace ? ["-i"] : []), expression, "sample.yml"]),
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
