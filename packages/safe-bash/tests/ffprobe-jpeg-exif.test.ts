import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe WASM 5.1.4 outputs, checked against FFmpeg 7.0.2.
const cases = [
  {
    "name": "little-endian camera tags",
    "inputHex": "ffd8ffe1004e45786966000049492a000800000003000f010200050000003200000010010200050000003800000031010200070000003e0000000000000041636d6500004c656166000053747564696f0000ffdb00430006040506050406060506070706080a100a0a09090a140e0f0c1017141818171416161a1d251f1a1b231c1616202c20232627292a29191f2d302d283025282928ffdb0043010707070a080a130a0a13281a161a2828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828ffc00011080002000403012200021101031101ffc4001500010100000000000000000000000000000006ffc40014100100000000000000000000000000000000ffc4001501010100000000000000000000000000000507ffc40014110100000000000000000000000000000000ffda000c03010002110311003f009400fa7cffd9",
    "tags": {
      "Make": "Acme",
      "Model": "Leaf",
      "Software": "Studio"
    },
    "selectedTags": {
      "Make": "Acme"
    }
  },
  {
    "name": "big-endian description tags",
    "inputHex": "ffd8ffe1004c4578696600004d4d002a000000080002010e00020000000a0000002601320002000000140000003000000000546573742073686f7400323032363a31303a31352031323a33343a353600ffdb00430006040506050406060506070706080a100a0a09090a140e0f0c1017141818171416161a1d251f1a1b231c1616202c20232627292a29191f2d302d283025282928ffdb0043010707070a080a130a0a13281a161a2828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828ffc00011080002000403012200021101031101ffc4001500010100000000000000000000000000000006ffc40014100100000000000000000000000000000000ffc4001501010100000000000000000000000000000507ffc40014110100000000000000000000000000000000ffda000c03010002110311003f009400fa7cffd9",
    "tags": {
      "ImageDescription": "Test shot",
      "DateTime": "2026:10:15 12:34:56"
    },
    "selectedTags": {
      "DateTime": "2026:10:15 12:34:56"
    }
  }
];

for (const fixture of cases) {
  test(`bundled ffprobe preserves JPEG EXIF ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      await writeFuseFile(fs, "/in.jpg", Buffer.from(fixture.inputHex, "hex"));
      for (const [selection, tags] of [["", fixture.tags], ["=Make,DateTime", fixture.selectedTags]] as const) {
        const result = await shell.exec(`ffprobe -v error -show_entries frame=width,height:frame_tags${selection} -of json /in.jpg`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), { frames: [{ width: 4, height: 2, tags }] });
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
