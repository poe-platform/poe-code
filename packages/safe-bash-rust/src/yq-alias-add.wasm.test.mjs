import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/alias-add-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native alias addition`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
    }
    const input = 'a: &v "same"\nb: *v\n';
    assert.equal((await shell.exec("cat > /aliases.yaml", {stdin: input})).exitCode, 0);
    const updated = await shell.exec(`yq -i '.b += "tail"' /aliases.yaml`);
    assert.deepEqual([updated.exitCode, updated.stdout, updated.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /aliases.yaml")).stdout, input);
    const rejected = await shell.exec("yq -i '.a += .b' /aliases.yaml");
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [1, "", "Error:  (b) cannot be added to a !!str (a)\n"]);
    assert.equal((await shell.exec("cat /aliases.yaml")).stdout, input);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq bounds sequence addition with an alias operand", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const stdin = `a: &v "${"x".repeat(800)}"\nb: *v\n`;
  try {
    // Include the retained alias presentation metadata as well as its string value.
    const options = {stdin, limits: {maxMemoryBytes: 24 * 1024}};
    assert.equal((await shell.exec("yq -ojson .b", options)).exitCode, 0);
    assert.equal((await shell.exec("yq -ojson '[.b, .b, .b, .b]'", options)).exitCode, 0);
    const result = await shell.exec("yq -ojson '[.b, .b, .b, .b] + .b'", options);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maxMemoryBytes/u);
    const admitted = await shell.exec("yq -ojson '[.b, .b, .b, .b] + .b'", {stdin, limits: {maxMemoryBytes: 32 * 1024}});
    assert.equal(admitted.exitCode, 0);
    assert.deepEqual(JSON.parse(admitted.stdout), Array(5).fill("x".repeat(800)));
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
