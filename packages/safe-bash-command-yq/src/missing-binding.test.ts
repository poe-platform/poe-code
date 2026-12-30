import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

// Outputs agree across Mike Farah yq 4.53.3, 4.54.3 and 4.55.1.
const cases = [
  ...["", " \n", "# note\n", "{}\n", "null\n"].flatMap(input => [
    [input, ".v as $x | $x", ""],
    [input, ".v as $x | [$x]", "[]\n"],
    [input, "[.v as $x | $x]", "[]\n"],
    [input, ".v as $x | [$x,$x]", "[]\n"],
    [input, ".v as $x | [$x // 42]", "[42]\n"],
    [input, '.v as $x | {"v":$x}', ""],
  ]),
  ...["null", "3", "false"].flatMap(value => [
    [`v: ${value}\n`, ".v as $x | $x", `${value}\n`],
    [`v: ${value}\n`, ".v as $x | [$x]", `[${value}]\n`],
    [`v: ${value}\n`, '.v as $x | {"v":$x}', `{"v":${value}}\n`],
  ]),
  ["{}\n", "[.v]", "[null]\n", "[]\n"],
  ["{}\n", ".v | [.]", "[null]\n"],
  ["{}\n", "99 as $x | .v as $x | [$x]", "[99]\n"],
  ["{}\n", "99 as $x | [(.v as $x | $x), $x]", "[99,99]\n"],
  ["{}\n", "select(false) as $x | [$x]", "[]\n"],
  ["{}\n", ".v | . as $x | [$x]", "[null]\n"],
  ["{}\n", "(.v // null) as $x | [$x]", "[null]\n"],
  ["[{v: 1}, {}]\n", ".[] | .v as $x | [$x]", "[1]\n[]\n"],
  ["[{v: 1}, {}]\n", "99 as $x | .[] | .v as $x | [$x]", "[1]\n[99]\n"],
  ...[
    [".v as $x | $x", "3\nnull\n", "3\nnull\n"],
    [".v as $x | [$x]", "[]\n[3]\n[null]\n", "[3,3,3]\n[null,null,null]\n"],
    ["[.v as $x | $x]", "[]\n[3]\n[null]\n", "[3,null]\n"],
    [".v as $x | [$x,$x]", "[]\n[3]\n[null]\n", "[3,3,3]\n[null,null,null]\n"],
    [".v as $x | [$x // 42]", "[42]\n[3]\n[42]\n", "[3,3,3]\n[42,42,42]\n"],
    ['.v as $x | {"v":$x}', '{"v":3}\n{"v":null}\n', '{"v":3}\n{"v":3}\n{"v":3}\n{"v":null}\n{"v":null}\n{"v":null}\n'],
  ].map(row => ["{}\n---\nv: 3\n---\nv: null\n", ...row]),
];

for (const [input, expression, evaluated, all = evaluated] of cases) {
  for (const mode of ["eval", "eval-all"]) for (const route of ["file", "stdin"]) {
    test(`yq missing binding ${mode} ${route}: ${expression} on ${JSON.stringify(input)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "", live = 0;
      const bytes = new TextEncoder().encode(input);
      try {
        await writeFuseFile(fs, "/a.yml", bytes);
        const result = await createYqCommand().execute({
          command: "yq", ...createCommandArguments([mode, "-o=json", "-I=0", expression!, route === "file" ? "/a.yml" : "-"]),
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: toByteSource(route === "stdin" ? input! : ""),
          memoryBudget: {reserve(size) {live += size; return () => {live -= size;};}},
          stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
          stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
        });
        assert.deepEqual({stdout, stderr, exitCode: result.exitCode}, {stdout: mode === "eval" ? evaluated : all, stderr: "", exitCode: 0});
        assert.deepEqual(await readFuseFile(fs, "/a.yml"), bytes);
        assert.equal(live, 0);
      } finally {await fs.destroy();}
    });
  }
}
