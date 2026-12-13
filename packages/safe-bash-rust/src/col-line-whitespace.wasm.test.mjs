import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-col/src/line-whitespace-cases.json" with {type: "json"};

test(`Rust col line-count whitespace matches native`, async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const item of cases) {
      for (const args of [["-l", item.value], [`-l${item.value}`], [`--lines=${item.value}`]]) {
        const command = "col " + args.map(arg => `'${arg}'`).join(" ");
        const result = await shell.exec(command, {stdin: "x\n"});
        assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
        if (item.exitCode === 0) assert.equal(result.stderr, "");
        else assert.ok(result.stderr.startsWith("col: bad -l argument"));
      }
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
