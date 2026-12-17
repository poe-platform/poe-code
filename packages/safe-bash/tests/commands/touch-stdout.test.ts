import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { touchCommands } from "../../src/commands/touch/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture } from "./helpers.js";

// GNU touch treats a bare dash as standard output, including duplicated descriptors.
for (const redirect of [">> /output", "3>> /output >&3"]) {
  test(`touch timestamps redirected stdout (${redirect})`, async t => {
    const fs = await fixture({ "/output": "keep\n" });
    const shell = new Shell({ fs }).use(touchCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`touch -d '2020-01-02 03:04:05' - ${redirect}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/output")).mtimeNs, 1577934245000000000n);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep\n");
    await assert.rejects(statFusePath(fs, "/-"), { code: "ENOENT" });
  });
}
