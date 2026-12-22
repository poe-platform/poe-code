import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

const input = Buffer.from("47494638396108000600f10000000000d2413b40b055335ad221ff0b4e45545343415045322e30030102000021f9040d030000002c010001000500040000021004c33004c3100c43300c43300cc130050021f9040d070000002c030000000400040000020d144511144151144511144151050021f9040d0b0000002c000003000500030000020c0441100441100441100441140021f90409130000002c020002000600030000020e0cc1300cc1300cc1300cc1300c51003b", "hex");
// Identical output recorded twice each with ImageMagick 7.1.2-35 and 7.1.2-37 Q16-HDRI.
const reference = Buffer.from("47494638396108000600f00000000000d2413b21ff0b4e45545343415045322e30030102000021f9040d030000002c0100010005000400000206446e91a978050021f9040d070000002c03000000040004008000000040b05502058c116897560021f904050b0000002c000000000100010000020244010021f90405130000002c02000200060003000002060c8297680c05003b", "hex");

for (const retained of [false, true]) {
  it.each([1, 2, 3])(`restores both initial patches before a transparent pause at scale %s (retained=${retained})`, async scale => {
    const files = new Map<string, Uint8Array>([["/in.gif", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) await writeFuseFile(filesystem, "/in.gif", input);
    const args = ["/in.gif", "-coalesce", ...(scale === 1 ? [] : ["-sample", `${scale * 100}%`]),
      "-layers", "OptimizeFrame", "-format", "%w,%h|%X,%Y|%T,%D;", "-write", "info:/out.meta", "GIF:/out.gif"];
    expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
      .toMatchObject({ exitCode: 0, stderr: "" });
    expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")))
      .toBe(`${5 * scale},${4 * scale}|+${scale},+${scale}|3,Previous;${4 * scale},${4 * scale}|+${3 * scale},+0|7,Previous;1,1|-1,-1|11,None;${6 * scale},${3 * scale}|+${2 * scale},+${2 * scale}|19,None;`);

    const gif = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
    const actual = decodeImage(gif, { animated: true });
    const expected = decodeImage(reference, { animated: true });
    expect(actual).toMatchObject({ width: 8 * scale, delay: [30, 70, 110, 190], loop: expected.loop });
    expect(actual.data.length).toBe(expected.data.length * scale * scale);
    for (let pixel = 0; pixel < actual.data.length / 4; pixel++) {
      const x = pixel % (8 * scale), y = Math.floor(pixel / (8 * scale));
      const source = (Math.floor(y / scale) * 8 + Math.floor(x / scale)) * 4;
      expect(actual.data[pixel * 4 + 3], `alpha at pixel ${pixel}`).toBe(expected.data[source + 3]);
      if (expected.data[source + 3]) expect(actual.data.subarray(pixel * 4, pixel * 4 + 3), `color at pixel ${pixel}`)
        .toEqual(expected.data.subarray(source, source + 3));
    }
    for (const page of [0, 1]) expect(decodeImage(gif, { page, coalesce: false }).disposal).toBe(3);
  });
}
