import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

// JPEG and exact RGBA recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAICAgMAAAAAAAAAAAAAAAEDAgQABRESIf/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHxEBAQABAwUBAAAAAAAAAAAAAQIDBAYRAAUHEiEV/9oADAMBAAIRAxEAPwA/29Cona3EqT1guwyERyfAJEDC2n8obs7DH5mg1jOHEsyM47SReD2uapA+ArwAHAB1fts+MNp737FoNyd80Zk1eqwYcuWyrxl5LxRV36Y6iBqlqvWTlVfq9f/Z", "base64");
const rgba = Buffer.from("e82b25ff126ae6ff1f67ddffef410effe92c0eff2362edff0fc578ffea3723ffdd3721ff", "hex");
function chunk(id: string, payload: Uint8Array): Buffer {
    const bytes = Buffer.alloc(8 + payload.length + payload.length % 2);
    bytes.write(id); bytes.writeUInt32BE(payload.length, 4); bytes.set(payload, 8);
    return bytes;
}
function djvu(...chunks: Uint8Array[]): Buffer {
    return Buffer.concat([Buffer.from("AT&T"), chunk("FORM", Buffer.concat([Buffer.from("DJVU"), ...chunks]))]);
}
const info = chunk("INFO", Buffer.from("000300031a0048001601", "hex"));
const background = chunk("BGjp", jpeg);

test("published ImageMagick reads a DJVU JPEG background through virtual Shell", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/tiny.djvu", djvu(info, background));
        await writeFuseFile(fs, "/plain.jpg", jpeg);
        for (const [input, format] of [["/tiny.djvu", "DJVU"], ["DJVU:/tiny.djvu", "DJVU"], ["/plain.jpg", "JPEG"]]) {
            const result = await shell.exec(`magick ${input} -depth 8 -write RGBA:/out.raw -format '%m:%w,%h;' info:`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stdout, `${format}:3,3;`);
            assert.equal(result.stderr, "");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), rgba);
        }
    } finally {
        await shell.dispose();
        await fs.destroy();
    }
});
