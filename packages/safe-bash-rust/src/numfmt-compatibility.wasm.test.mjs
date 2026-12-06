import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => {shell = await createRustWasmBash({forceNative: true, cwd: "/"});});
after(async () => {await shell?.dispose();});
const cases = ["units", "fields", "numbers", "suffixes", "formats", "options"].flatMap(name => JSON.parse(readFileSync(new URL(`../../safe-bash-command-numfmt/tests/${name}.json`, import.meta.url), "utf8")));
for (const entry of cases) test(`Rust numfmt: ${JSON.stringify(entry.args)}`, async () => {
  const source = `LC_ALL=C numfmt ${entry.args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ")}`;
  const result = await shell.exec(source, {stdin: entry.stdin ?? ""});
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [entry.exitCode, entry.stdout, entry.stderr]);
  assert.equal(shell._companion, null);
});

test("Rust numfmt admits 64-bit format widths against the output budget", async () => {
  for (const width of ["4294967296", "-4294967296"]) {
    for (const option of [`--format=%${width}f`, `--padding=${width}`]) {
      await assert.rejects(shell.exec(`numfmt ${option} 1`, {limits: {maxOutputBytes: 64}}),
        error => error.limit === "maxOutputBytes");
    }
  }
});

test("Rust numfmt applies grouping from format flags and options", async () => {
  for (const option of ["--grouping", '--format="%\'f"']) {
    const result = await shell.exec(`LC_ALL=en_US.UTF8 numfmt ${option} 1000`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1,000\n", ""]);
  }
});
