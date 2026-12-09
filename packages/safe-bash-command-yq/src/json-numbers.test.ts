import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import {evalSyncYqPrep} from "./sync.js";

// Byte expectations checked against Mike yq 4.54.3.
for (const [expression, input, expected] of [
  ...["1.20", "1e3", "1e+03", "1E3", "-0.0", "1e-07", "0.00000010"].map(value => [value, "", value] as const),
  ["[1.20,-0.0,1e+03,9223372036854775807]", "", "[1.20,-0.0,1e+03,9223372036854775807]"],
  ['{"value": 1e+03}', "", '{"value":1e+03}'],
  ['{"value": -1.20, "zero": -0.0}', "", '{"value":-1.20,"zero":-0.0}'],
  [".", "a: 1.20\nb: 1e+03\nc: -0.0\n", '{"a":1.20,"b":1e+03,"c":-0.0}'],
  [".", '[1.20,1e+03,-0.0,"1.20"]', '[1.20,1e+03,-0.0,"1.20"]'],
  [".a[]", "a: [1.20, 1e+03, -0.0]\n", "1.20\n1e+03\n-0.0"],
  [".", "!!float 1.20\n", "1.20"],
  [".", '!!float "1e+03"\n', "1e+03"],
  ["1.20 + 0", "", "1.2"],
  ["-0", "", "0"],
  [".", 'a: "1.20"\nb: !!str 1e+03\n', '{"a":"1.20","b":"1e+03"}'],
] as const) test(`yq JSON numeric spelling: ${expression} on ${JSON.stringify(input)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([...(input ? [] : ["-n"]), "-ojson", "-I0", "--", expression]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, `${expected}\n`, ""]);
});

test("yq synchronous preparation defers numbers whose spelling needs the YAML nodes", () => {
  for (const input of ["a: 1.20", "a: 1e3", "a: -0.0", "[1.20]", "[1e3]", "{\"a\":9007199254740993}"]) {
    assert.equal(evalSyncYqPrep(new TextEncoder().encode(input), ["-ojson", "."]), undefined, input);
  }
  assert.equal(evalSyncYqPrep(undefined, ["-n", "-ojson", "1e3"]), undefined);
  assert.ok(evalSyncYqPrep(new TextEncoder().encode("a: 42"), ["-ojson", ".a"]));
});
