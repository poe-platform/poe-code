import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Independently authored 3x3 JPEG: Photoshop resource 0x0404 contains IPTC
// 2:5=Tulip and 2:120=Local red; EXIF orientation is 6 (RightTop).
const input = Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffed003450686f746f73686f7020332e30003842494d04040000000000181c0205000554756c69701c027800094c6f63616c20726564ffe000104a46494600010100000100010000ffdb004300030202020202030202020303030304060404040404080606050609080a0a090809090a0c0f0c0a0b0e0b09090d110d0e0f101011100a0c12131210130f101010ffdb00430103030304030408040408100b090b1010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010101010ffc00011080003000303011100021101031101ffc40014000100000000000000000000000000000007ffc4001c1000020202030000000000000000000000010302040005111221ffc4001501010100000000000000000000000000000607ffc4001f1101010001030501000000000000000000010203040611000507122115ffda000c03010002110311003f003fdbd0a89dadc4a93d60bb0c844727c02440c2da7f286ecec31f99a0d6338712cc8ce3b491783dae6a903e02bc001c00757edb3e30da7bdfb16837277cd199357aac1872e5b2af19792f1455dfa63a881aa5aaf5939557eaf5ffd9", "hex");
// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including the trailing newline.
const expected = '8BIM#1028="IPTC"\n2#5#Image Name="Tulip"\n2#120#Caption="Local red"\n';

test("bundled ImageMagick extracts 8BIMTEXT at the requested path without changing the input", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    command: "magick", fs, cwd: "/", env: {}, stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal
  };
  const control = ["/tagged.jpg", "-format", "%wx%h %[profiles] %[orientation]", "info:"];
  try {
    await writeFuseFile(fs, "/tagged.jpg", input);
    for (const args of [
      control,
      ["/tagged.jpg", "8BIMTEXT:/out.bin"],
      ["/tagged.jpg", "-write", "8bimtext:/middle.bin", ...control.slice(1)],
      ["/tagged.jpg", "8BIMTEXT:-"],
      control
    ]) {
      stdout.length = 0;
      stderr.length = 0;
      const result = await createMagickCommand().execute({ ...context, args });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), args.at(-1) === "info:" ? "3x3 8bim,exif,iptc RightTop" : args.at(-1) === "8BIMTEXT:-" ? expected : "");
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.bin")), Buffer.from(expected));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/middle.bin")), Buffer.from(expected));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/tagged.jpg")), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["middle.bin", "out.bin", "tagged.jpg"]);
  } finally { await fs.destroy(); }
});
