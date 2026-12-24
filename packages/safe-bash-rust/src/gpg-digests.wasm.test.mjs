import assert from "node:assert/strict";
import test from "node:test";
import {readFuseDirectory} from "@poe-code/safe-fs/runtime-core";
import {RustWasmBash} from "./index.js";
import fixtures from "../../safe-bash-command-gpg/tests/digests.json" with {type: "json"};

for (const row of fixtures) test(`native GPG digest: ${row.args.join(" ")}`, async () => {
  const files = Object.fromEntries(Object.entries(row.files).map(([name, value]) =>
    ["/" + name, typeof value === "string" ? value : value.text.repeat(value.repeat)]));
  const shell = new RustWasmBash({forceNative: true, files, cwd: "/", env: {GNUPGHOME: "/unavailable"}});
  try {
    const before = await readFuseDirectory(shell.fs, "/");
    const result = await shell.exec("gpg " + row.args.map(arg => "'" + arg + "'").join(" "), {stdin: row.stdin});
    assert.deepEqual({exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr},
      {exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr});
    assert.deepEqual(await readFuseDirectory(shell.fs, "/"), before);
  } finally {await shell.dispose();}
});

test("native GPG digests preserve input/output budgets and bypass keyring setup", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/data": "abc", "/keys/keyring.json": "invalid keyring"}});
  try {
    const result = await shell.exec("gpg --no-options --homedir /keys --print-md SHA256 < /data");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, fixtures.find(row => row.args.at(-1) === "SHA256").stdout);
    await assert.rejects(shell.exec("gpg --print-md SHA256 /data /data", {limits: {maxInputBytes: 5}}), {limit: "maxInputBytes"});
    await assert.rejects(shell.exec("gpg --print-md SHA256 /data", {limits: {maxOutputBytes: 8}}), {limit: "maxOutputBytes"});
  } finally {await shell.dispose();}
});
