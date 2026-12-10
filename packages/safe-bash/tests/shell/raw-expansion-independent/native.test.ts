import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { printfCommand } from "../../../src/commands/basic.js";
import { nativeCases } from "./native-cases.js";

for (const fixture of nativeCases) {
  test(`native saved UTF-8 script ${fixture.locale}: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = Buffer.from(fixture.script);
    assert.equal(new TextDecoder("utf8", { fatal: true }).decode(source), fixture.script);
    await writeFuseFile(fs, "/review.sh", source);
    await writeFuseFile(fs, "/sentinel", Uint8Array.of(0, 128, 255));
    const shell = new Shell({ fs: fs, env: { LC_ALL: fixture.locale, TZ: "UTC" } });
    shell.commands.register(printfCommand);
    try {
      const result = await shell.exec("sh /review.sh");
      assert.equal(result.exitCode, fixture.status, result.stderr);
      assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), fixture.stdoutHex);
      assert.equal(Buffer.from(result.stderrBytes).toString("hex"), fixture.stderrHex);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["review.sh", "sentinel"]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/review.sh")), source);
      assert.deepEqual(await readFuseFile(fs, "/sentinel"), Uint8Array.of(0, 128, 255));
    } finally { await shell.dispose(); }
  });
}
