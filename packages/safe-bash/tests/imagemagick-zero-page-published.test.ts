import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Independent MIFF inputs and recorded ImageMagick 7.1.2-37/38 results.
// The first raster defines the zero-sized page; merging can grow only the raster.
for (const { name, page, options, geometry, rgba, reverse = false, delay = "3", ticks = "20" } of [
    { name: "imported background", page: "0x0+0+0", options: "", geometry: "3x2|2x2+0+0", rgba: "00ff00ff0000ffffff0000ff0000ffffff0000ff00000000" },
    { name: "transparent override", page: "0x0+0+0", options: "-background none", geometry: "3x2|2x2+0+0", rgba: "00ff00ff0000ffffff0000ff0000ffffff0000ff00000000" },
    { name: "white override", page: "0x0+0+0", options: "-background white", geometry: "3x2|2x2+0+0", rgba: "00ff00ff0000ffffff0000ff0000ffffff0000ffffffffff" },
    { name: "explicit page override", page: "0x0+0+0", options: "-background none -set page 8x6+0+0", geometry: "3x2|8x6+0+0", rgba: "00ff00ff0000ffffff0000ff0000ffffff0000ff00000000" },
    { name: "nonzero signed page", page: "8x6-2+1", options: "-background none", geometry: "3x2|8x6-2+1", rgba: "00ff00ff0000ffffff0000ff0000ffffff0000ff00000000" },
    { name: "reversed frames", page: "0x0+0+0", options: "-background none", geometry: "3x2|3x1+0+0", rgba: "ff0000ff00ff00ffff0000ff0000ffffff0000ff00000000", reverse: true, delay: "7", ticks: "50" }
]) {
    test(`bundled magick resolves zero MIFF pages before merging: ${name}`, async () => {
        const frames = [
            { width: 2, height: 2, pixels: "ff0000ff00ff00ff0000ffffff0000ff", delay: 3, ticks: 20, dispose: "None" },
            { width: 3, height: 1, pixels: "00ff00ff0000ffffff0000ff", delay: 7, ticks: 50, dispose: "Background" }
        ].map(frame => Buffer.concat([
            Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${frame.width} rows=${frame.height} depth=8\ncolorspace=sRGB compression=None\nbackground-color=none\ndelay=${frame.delay} ticks-per-second=${frame.ticks} dispose=${frame.dispose}\npage=${page}\n\f\n:\x1a`),
            Buffer.from(frame.pixels, "hex")
        ]));
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
        try {
            await writeFuseFile(fs, "/in.miff", Buffer.concat(reverse ? frames.reverse() : frames));
            const result = await shell.exec(`magick /in.miff ${options} -layers Merge -depth 8 /out.miff`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            const output = Buffer.from(await readFuseFile(fs, "/out.miff"));
            const header = output.subarray(0, output.indexOf(26)).toString();
            assert.ok(header.includes(`\ndelay=${delay}\n`), header);
            assert.ok(header.includes(`\nticks-per-second=${ticks}\n`), header);
            assert.ok(!header.includes("dispose=") || header.includes("dispose=Undefined"), header);
            const reread = await shell.exec("magick /out.miff -depth 8 -write rgba:/out.rgba -format '%wx%h|%g' info:");
            assert.equal(reread.exitCode, 0, reread.stderr);
            assert.equal(reread.stderr, "");
            assert.equal(reread.stdout, geometry);
            assert.equal(Buffer.from(await readFuseFile(fs, "/out.rgba")).toString("hex"), rgba);
        } finally { await shell.dispose(); await fs.destroy(); }
    });
}

for (const { options, page, geometry, hash } of [
    { options: "-transpose", page: "3x5+0+0", geometry: "5x3|3x5+0+0", hash: "1d37d91ec252f1493a120d744bd581a0bc97020c0be4212d7bad29e1c0dd3944" },
    { options: "-transverse", page: "3x5-2+2", geometry: "5x3|3x5-2+2", hash: "815951444140e46ff66e4174c592e0fd92507bb9b89d9087b2971d03d8d7bf52" },
    { options: "-background '#234567' -gravity Northwest -splice 1x1-1+1", page: "4x6+0+0", geometry: "4x6|288x432+0+0", hash: "f12b0c701e06c69239c8c662807f92dba0a1040c985431fcdb6311106b3b236f" },
    { options: "-background '#234567' -gravity Northwest -extent 5x7+0+0", page: "5x7+0+0", geometry: "5x7|360x504+0+0", hash: "31b6a2b010cfc6e55335aa98f081ecb5c2e0c488cfb76ddfe6380560b477ea79" },
    { options: "-mattecolor '#234567' -frame 2x2+0+0", page: "7x9+0+0", geometry: "7x9|504x648+0+0", hash: "b2d6e94e6e9d2bb8990de99b294f546f6250d45d8d21bdc34e677091981a312e" }
]) {
    test(`bundled magick retains zero-page MIFF geometry through ${options}`, async () => {
        const input = Buffer.concat([
            Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=3 rows=5 depth=8\ncolorspace=sRGB compression=None\nbackground-color=none\ndelay=3 ticks-per-second=20 dispose=None\npage=0x0+0+0\n\f\n:\x1a"),
            Buffer.from("175bb1ff3c90f8ff61c53fff86fa86ffab2fcdffd06414fff5995bff1acea2ff3f03e9ff643830ff896d77ffaea2beffd3d705fff80c4cff1d4193ff", "hex")
        ]);
        const fs = createMemoryFuseFileSystem();
        const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
        try {
            await writeFuseFile(fs, "/in.miff", input);
            const result = await shell.exec(`magick /in.miff ${options} -depth 8 /out.miff`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            const output = Buffer.from(await readFuseFile(fs, "/out.miff"));
            const header = output.subarray(0, output.indexOf(26)).toString();
            for (const field of [`page=${page}`, "delay=3", "ticks-per-second=20", "dispose=None"]) {
                assert.ok(header.includes(`\n${field}\n`), header);
            }
            // MIFF rereading recognizes 4x6, 5x7 and 7x9 as named paper sizes.
            const reread = await shell.exec("magick /out.miff -depth 8 -write rgba:/out.rgba -format '%wx%h|%g' info:");
            assert.equal(reread.exitCode, 0, reread.stderr);
            assert.equal(reread.stderr, "");
            assert.equal(reread.stdout, geometry);
            assert.equal(createHash("sha256").update(await readFuseFile(fs, "/out.rgba")).digest("hex"), hash);
        } finally { await shell.dispose(); await fs.destroy(); }
    });
}
