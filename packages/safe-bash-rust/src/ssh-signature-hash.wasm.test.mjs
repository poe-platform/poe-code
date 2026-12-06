import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../../safe-bash-command-ssh/tests/fixtures/sshsig.json", import.meta.url), "utf8"));
for (const vector of fixture.vectors) {
  test(`native SSHSIG verifies the declared ${vector.algorithm} hash`, async () => {
    const shell = new RustWasmBash({forceNative: true, files: {
      "/signature": vector.armor, "/allowed": `alice ${fixture.publicKey}\n`, "/payload": fixture.payload,
    }});
    try {
      for (const mode of ["verify", "check-novalidate"]) {
        const args = `-Y ${mode} -n file -s /signature${mode === "verify" ? " -I alice -f /allowed" : ""}`;
        const result = await shell.exec(`ssh-keygen ${args} < /payload`);
        assert.equal(result.exitCode, vector.valid ? 0 : 1, result.stderr);
        if (vector.valid) assert.match(result.stdout, /Good "file" signature/);
        else assert.equal(result.stdout, "");
        assert.equal((await shell.exec(`printf tampered | ssh-keygen ${args}`)).exitCode, 1);
      }
    } finally { await shell.dispose(); }
  });
}
