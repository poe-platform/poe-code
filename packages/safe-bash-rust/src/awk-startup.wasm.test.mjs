import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => {shell = await createRustWasmBash({forceNative: true, cwd: "/"});});
after(async () => {await shell?.dispose();});
for (const fixture of ["startup", "counters"]) {
  const cases = JSON.parse(readFileSync(new URL(`../../safe-bash-command-awk/tests/${fixture}.json`, import.meta.url), "utf8"));
  for (const entry of cases) test(`Rust awk ${fixture}: ${entry.name}`, async () => {
    const source = `LC_ALL=C awk ${entry.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ")}`;
    const result = await shell.exec(source, {stdin: entry.stdin});
    assert.deepEqual([result.exitCode, result.stdout], [entry.exitCode, entry.stdout]);
    if (entry.exitCode) assert.match(result.stderr, /NF/);
    else assert.equal(result.stderr, "");
    assert.equal(shell._companion, null);
  });
}
