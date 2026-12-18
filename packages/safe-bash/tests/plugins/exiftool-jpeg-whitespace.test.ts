import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool normalizes trailing JPEG Model whitespace", async t => {
  const cases: { tag: string; value: string; jpeg: string; json: string; text: string }[] = JSON.parse(
    await readFile(new URL("../../../safe-bash-rust/tests/fixtures/exiftool-jpeg-whitespace.json", import.meta.url), "utf8"),
  );
  const fixture = cases.find(item => item.tag === "Model" && item.value === "Camera\t")!;
  const bytes = new Uint8Array(Buffer.from(fixture.jpeg, "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const json = await shell.exec("exiftool -j -Model /photo.jpg");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "/photo.jpg", Model: fixture.json }]);
  const text = await shell.exec("exiftool -n -s3 -Model /photo.jpg");
  assert.deepEqual({ exitCode: text.exitCode, stdout: text.stdout, stderr: text.stderr },
    { exitCode: 0, stdout: fixture.text, stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), bytes);
});
