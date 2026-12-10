import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-base-encoding-engine/src/wrap-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} base encoding wrap widths match native`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      for (const command of ["basenc --base64", "basenc --z85", "base32", "base64"]) {
        const encoding = command === "basenc --base64" ? "base64" : command === "basenc --z85" ? "z85" : command;
        for (const args of [["-w", item.value], [`-w${item.value}`], [`--wrap=${item.value}`]]) {
          // The pipeline also exercises TypeScript's synchronous encoder optimizations.
          const script = `printf abcd | ${command} ` + args.map(arg => `'${arg}'`).join(" ");
          const result = await shell.exec(script);
          assert.deepEqual([result.exitCode, result.stdout], [item.exitCode === 0 ? 0 : command.startsWith("basenc") ? 1 : 2, item.outputs[encoding] ?? ""], script);
          assert.equal(result.stderr.length > 0, item.exitCode !== 0, script);
        }
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
