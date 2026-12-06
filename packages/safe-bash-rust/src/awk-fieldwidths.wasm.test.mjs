import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => { shell = await createRustWasmBash({forceNative: true, cwd: "/"}); });
after(async () => { await shell?.dispose(); });
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-awk/tests/fieldwidths.json", import.meta.url), "utf8"));
for (const entry of cases) test(`Rust awk fixed widths: ${entry.name}`, async () => {
  const source = `LC_ALL=C awk ${entry.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ")}`;
  const result = await shell.exec(source, {stdin: Buffer.from(entry.stdin, "hex")});
  assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes).toString("hex")], [entry.exitCode, entry.stdout]);
  if (entry.exitCode) assert.match(result.stderr, /FIELDWIDTHS/);
  else assert.equal(result.stderr, "");
  assert.equal(shell._companion, null);
});
