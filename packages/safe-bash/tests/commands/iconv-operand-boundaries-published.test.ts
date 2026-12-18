import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { evalSyncIconv, iconvCommands } from "../../src/commands/iconv/index.js";

test("published iconv declines UTF-8 completed across input files without writing", t => {
  const write = t.mock.fn(() => true);
  const output = evalSyncIconv(undefined, ["-f", "UTF-8", "-t", "UTF-8", "-o", "/result", "/first", "/second"],
    path => path === "/first" ? Uint8Array.of(0xe2) : Uint8Array.of(0x82, 0xac), write);
  assert.equal(output, undefined);
  assert.equal(write.mock.callCount(), 0);
});

for (const later of ["/second", "-"]) {
  test(`published iconv substitution preserves incomplete input before ${later}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(iconvCommands());
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/first", Uint8Array.of(0xe2));
    await writeFuseFile(fs, "/second", Uint8Array.of(0x82, 0xac));
    await writeFuseFile(fs, "/result", Buffer.from("KEEP"));
    const result = await shell.exec(`value=$(iconv -f UTF-8 -t UTF-8 -o /result /first ${later})`, {
      stdin: Uint8Array.of(0x82, 0xac),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "iconv: incomplete character or shift sequence at end of buffer\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "KEEP");
  });
}
