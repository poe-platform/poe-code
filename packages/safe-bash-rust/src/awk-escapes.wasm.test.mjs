import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => { shell = await createRustWasmBash({forceNative: true, cwd: "/"}); });
after(async () => { await shell?.dispose(); });
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-awk/tests/escapes.json", import.meta.url), "utf8"));
for (const entry of cases) test(`Rust awk escape bytes: ${entry.name}`, async () => {
  const source = `LC_ALL=C awk ${entry.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ")}`;
  const result = await shell.exec(source, {stdin: Buffer.from(entry.stdin, "hex")});
  assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes).toString("hex")], [0, "", entry.stdout]);
  assert.equal(shell._companion, null);
});
