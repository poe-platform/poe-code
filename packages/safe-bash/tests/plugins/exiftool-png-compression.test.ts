import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled exiftool compresses PNG text directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const input = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000b74455874417574686f7200426c7565679ff0570000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082", "hex"));
  const title = "Blue sky ".repeat(20);
  for (const substitution of [false, true]) {
    const path = substitution ? "/substitution.png" : "/direct.png";
    await writeFuseFile(fs, path, input);
    const command = `exiftool ${substitution ? "-z" : "-zip"} '-Title=${title}' ${path}`;
    const result = await shell.exec(substitution ? `result=$(${command}); printf '%s\n' "$result"` : command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files updated\n");
    assert.equal(result.stderr, "");
    const image = Buffer.from(await readFuseFile(fs, path));
    const offset = image.indexOf(Buffer.from("zTXtTitle\0\0"));
    assert.ok(offset > 0, "Title uses zTXt with compression method zero");
    const length = image.readUInt32BE(offset - 4);
    assert.equal(inflateSync(image.subarray(offset + 11, offset + 4 + length)).toString(), title);
    assert.deepEqual(await readFuseFile(fs, path + "_original"), input);
    assert.equal((await shell.exec(`exiftool -b -Title ${path}`)).stdout, title);
  }
});
