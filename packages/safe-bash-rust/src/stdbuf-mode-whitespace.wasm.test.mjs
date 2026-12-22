import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-stdbuf/src/mode-whitespace-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} stdbuf mode whitespace matches native`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const long = item.stream === "i" ? "input" : item.stream === "o" ? "output" : "error";
      for (const args of [[`-${item.stream}`, item.value], [`--${long}=${item.value}`]]) {
        const script = "stdbuf " + args.map(arg => `'${arg}'`).join(" ") + " printf child";
        const result = await shell.exec(script);
        assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], script);
        const diagnostic = runtime === "Rust"
          ? "line buffering stdin is meaningless"
          : "line buffering standard input is meaningless";
        assert.equal(result.stderr.includes(diagnostic), item.lineBufferError, script);
        if (item.exitCode === 0) assert.equal(result.stderr, "", script);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
