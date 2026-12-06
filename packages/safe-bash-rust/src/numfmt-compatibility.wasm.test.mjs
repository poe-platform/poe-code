import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => {shell = await createRustWasmBash({forceNative: true, cwd: "/"});});
after(async () => {await shell?.dispose();});
const cases = ["units", "fields", "numbers", "suffixes"].flatMap(name => JSON.parse(readFileSync(new URL(`../../safe-bash-command-numfmt/tests/${name}.json`, import.meta.url), "utf8")));
for (const entry of cases) test(`Rust numfmt: ${JSON.stringify(entry.args)}`, async () => {
  const source = `LC_ALL=C numfmt ${entry.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ")}`;
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [entry.exitCode, entry.stdout, entry.stderr]);
  assert.equal(shell._companion, null);
});
