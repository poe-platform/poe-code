import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-col/src/line-whitespace-cases.json" with {type: "json"};
import whitespace from "../tests/fixtures/col-whitespace.json" with {type: "json"};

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

test("Rust col treats C.UTF-8 whitespace as cursor movement", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const {input, stdout, spaces = stdout} of whitespace.cases) {
      for (const options of ["", "-p", "-x", "-xp"]) {
        const expected = options.includes("x") ? spaces : stdout;
        const result = await shell.exec(`LC_ALL=C.UTF-8 col ${options}`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], JSON.stringify({input, options}));
      }
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust col bounds expanded Unicode spacing", async () => {
  const shell = new RustWasmBash({forceNative: true, limits: {maxOutputBytes: 9}});
  try {
    await assert.rejects(shell.exec("col -x", {stdin: "\u3000".repeat(4) + "Z\n"}), /maxOutputBytes/);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
