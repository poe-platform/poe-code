import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { jpegtranCommands } from "../../src/commands/jpegtran/index.js";

test("published jpegtran plugin transforms a complete JPEG through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.jpg", Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwMDAgQDAwMEBAQFBgoGBgUFBgwICQcKDgwPDg4MDQ0PERYTDxAVEQ0NExoTFRcYGRkZDxIbHRsYHRYYGRj/wAALCAAQABABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/ACiiiv/Z", "base64"));
  const shell = new Shell({ fs }).use(jpegtranCommands());
  t.after(() => shell.dispose());
  for (const [transform, copy] of [["-rotate 90", "all"], ["-rotate 180", "all"], ["-rotate 90", "none"], ["-flip horizontal", "all"]] as const) {
    const result = await shell.exec(`jpegtran -copy ${copy} ${transform} -perfect -outfile /output.jpg /source.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/output.jpg");
    assert.deepEqual([...output.slice(0, 2)], [255, 216]);
    assert.deepEqual([...output.slice(-2)], [255, 217]);
    assert.equal(Buffer.from(output).includes(Buffer.from("JFIF")), copy === "all");
  }
  const output = await readFuseFile(fs, "/output.jpg");
  const original = output.slice();
  const unsupported = await shell.exec("jpegtran -copy all -rotate 270 -perfect -outfile /output.jpg /source.jpg");
  assert.equal(unsupported.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/output.jpg"), original);
  const help = await shell.exec("jpegtran -help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.includes("-perfect"));
});
