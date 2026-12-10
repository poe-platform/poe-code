import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/explode-update-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq explode materializes selected updates`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const command = "yq " + c.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
      const result = await shell.exec(command, {stdin: c.input, env: c.env});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr].slice(0, c.expected.length), c.expected, command + "\n" + c.input);
    }
    for (const envSource of [false, true]) {
      const input = "x: &a {self: *a}\ny: *a\n";
      const result = await shell.exec(envSource
        ? "yq -n 'env(YQ_PARITY_VALUE) | .y |= explode(.)'"
        : "yq '.y |= explode(.)'", envSource ? {env: {YQ_PARITY_VALUE: input}} : {stdin: input});
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("maxDepth") || result.stderr.includes("alias"), result.stderr);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
