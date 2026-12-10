import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} zgrep honors the first information option`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [args, expected] of [
      ["--unknown --help", "help"], ["--help --unknown", "help"],
      ["--help --version", "help"], ["--version --help", "version"],
      ["--help=yes --version", "version"], ["--version=yes --help", "help"],
      ["-iVQ", "version"], ["-m bad --help", "help"], ["--help -r", "help"],
      ["--he --version", "help"], ["--help -f /missing", "help"], ["-D read --help", "help"],
    ]) {
      const stdin = (async function* () {assert.fail("information must not read stdin"); yield new Uint8Array();})();
      const result = await shell.exec(`zgrep ${args} /missing.gz`, {stdin: runtime === "Rust" && !WebAssembly.Suspending ? "" : stdin});
      assert.equal(result.exitCode, 0, `${args}: ${result.stderr}`);
      assert.equal(result.stderr, "");
      if (expected === "help") assert.match(result.stdout, /^Usage:/u);
      else assert.equal(result.stdout, "zgrep (safe-bash)\n");
    }
    for (const command of ["zgrep -r --help", "zgrep --recursive --version", "grep --unknown --help", "grep --version --unknown"]) {
      assert.equal((await shell.exec(command)).exitCode, 2, command);
    }
    for (const args of ["-e --version", "-- --version"]) {
      const result = await shell.exec(`printf '%s\\n' --version | zgrep ${args}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "--version\n", ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
