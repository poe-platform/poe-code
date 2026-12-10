import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import {readFileSync} from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-zgrep/src/pattern-information-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} zgrep checks pattern sources before information`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    assert.equal((await shell.exec("mkdir /dir; printf '[\\n' > /patterns; printf '[\\n' > /--help")).exitCode, 0);
    for (const item of cases) {
      const command = `zgrep ${item.args.map(arg => `'${arg}'`).join(" ")}`;
      const result = await shell.exec(command, {stdin: "--help\n[\n"});
      assert.equal(result.exitCode, item.exitCode, `${command}: ${result.stderr}`);
      if (item.expected === "missing" || item.expected === "directory") {
        assert.equal(result.stdout, "", command);
        assert.match(result.stderr, item.expected === "missing" ? /ENOENT/u : /EISDIR/u, command);
      } else {
        assert.equal(result.stderr, "", command);
        if (item.expected === "help") assert.match(result.stdout, /^Usage:/u, command);
        else assert.equal(result.stdout, item.expected === "version" ? "zgrep (safe-bash)\n" : "--help\n", command);
      }
    }
    for (const args of ["--help -f-", "--version -f-", "-fpatterns --help"]) {
      const result = await shell.exec(`printf payload | { zgrep ${args} > /information; cat; }`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "payload", ""], args);
    }
    for (const information of ["--help", "--version"]) {
      await assert.rejects(shell.exec(`zgrep -f- ${information}`, {stdin: "hit\n", limits: {maxInputBytes: 3}}), {name: "ShellLimitError", limit: "maxInputBytes"});
      if (runtime === "TypeScript" || WebAssembly.Suspending) {
        const stdin = (async function* () {assert.fail("information must not read later stdin patterns"); yield new Uint8Array();})();
        assert.equal((await shell.exec(`zgrep ${information} -f-`, {stdin})).exitCode, 0);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
