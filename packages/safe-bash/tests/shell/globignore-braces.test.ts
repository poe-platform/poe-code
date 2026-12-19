import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Runtime } from "../../src/shell/runtime.js";
import { ValueScope } from "../../src/shell/value-state.js";
import { setup } from "./helpers.js";

for (const recursive of [false, true]) {
  test(`brace alternatives compile wildcard exclusions once (recursive=${recursive})`, async context => {
    const { fs, shell } = setup();
    const patterns = [...Array.from({ length: 16 }, (_, index) => `temp${index}*.log`), recursive ? "r[23]/*.csv" : "r[23].csv"];
    const builds = new Map(patterns.map(pattern => [pattern, 0]));
    for (let index = 1; index <= 4; index++) {
      if (recursive) await mkdirFusePath(fs, `/r${index}`);
      await writeFuseFile(fs, recursive ? `/r${index}/data.csv` : `/r${index}.csv`, new Uint8Array());
    }
    const from = Array.from;
    context.mock.method(Array, "from", function (...args: Parameters<typeof Array.from>) {
      const input = args[0];
      if (typeof input === "string" && builds.has(input)) builds.set(input, builds.get(input)! + 1);
      return Reflect.apply(from, Array, args);
    });
    try {
      const result = await shell.exec(`shopt -s nullglob ${recursive ? "globstar" : ""}; GLOBIGNORE='${patterns.join(":")}'; args r{4,2,1,3}${recursive ? "/**/*.csv" : ".*"}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), recursive ? ["r4/data.csv", "r1/data.csv"] : ["r4.csv", "r1.csv"]);
      assert.deepEqual([...builds], patterns.map(pattern => [pattern, 1]));
    } finally { await shell.dispose(); }
  });
}

test("brace exclusions follow subsequent value and matching-option changes", async () => {
  const { fs, shell } = setup();
  for (const name of ["r1.csv", "r2.csv", "r3.csv"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  try {
    const result = await shell.exec(`shopt -s nullglob
GLOBIGNORE='r[23].csv'; say r{3,2,1}.*
GLOBIGNORE='R[13].CSV'; say r{3,2,1}.*
shopt -s nocaseglob; say r{3,2,1}.*
shopt -u nocaseglob; GLOBIGNORE='r@(1|2).csv'; say r{3,2,1}.*
shopt -s extglob; say r{3,2,1}.*
unset GLOBIGNORE; say r{3,2,1}.*`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "r1.csv\nr3.csv r2.csv r1.csv\nr2.csv\nr3.csv r2.csv r1.csv\nr3.csv\nr3.csv r2.csv r1.csv\n");
  } finally { await shell.dispose(); }
});

for (const finish of ["success", "failglob", "cancel"] as const) {
  test(`brace matcher allocations survive alternatives and close on ${finish}`, async context => {
    const pattern = "never_match_this_exclusion_*.csv";
    const scopes = new Map<ValueScope, boolean>();
    const reserve = ValueScope.prototype.reserve;
    const close = ValueScope.prototype.close;
    context.mock.method(ValueScope.prototype, "reserve", function (this: ValueScope, ...args: Parameters<ValueScope["reserve"]>) {
      const result = reserve.apply(this, args);
      if (args[0] === 128 + pattern.length * 64) scopes.set(this, false);
      return result;
    });
    context.mock.method(ValueScope.prototype, "close", function (this: ValueScope) {
      close.call(this);
      if (scopes.has(this)) scopes.set(this, true);
    });
    const controller = new AbortController();
    const reason = { cancelled: "brace glob" };
    const glob = Runtime.prototype.glob;
    let alternatives = 0;
    context.mock.method(Runtime.prototype, "glob", async function (this: Runtime, ...args: Parameters<Runtime["glob"]>) {
      if (args[0] === "r2.*" && finish === "cancel") controller.abort(reason);
      const result = await glob.apply(this, args);
      if (args[0] === "r1.*" || args[0] === "r2.*") {
        alternatives++;
        assert.equal(scopes.size, 1);
        assert.deepEqual([...scopes.values()], [false]);
      }
      return result;
    });
    const { fs, shell } = setup();
    for (const name of ["r1.csv", "r2.csv"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    try {
      const pending = shell.exec(`GLOBIGNORE='${pattern}:r2.*'; ${finish === "failglob" ? "shopt -s failglob;" : ""} args r{1,2}.*`, { signal: controller.signal });
      if (finish === "cancel") await assert.rejects(pending, error => error === reason);
      else {
        const result = await pending;
        assert.equal(result.exitCode, finish === "failglob" ? 1 : 0, result.stderr);
        if (finish === "success") {
          assert.equal(result.stdout, '["r1.csv","r2.*"]');
          assert.equal(result.stderr, "");
        } else assert.ok(result.stderr.includes("no match: r2.*"));
      }
      assert.equal(alternatives, finish === "success" ? 2 : 1);
      assert.deepEqual([...scopes.values()], [true]);
    } finally { await shell.dispose(); }
  });
}
