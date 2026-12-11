import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, unsigned MIFF decoded to big-endian RGBA16.

for (const intermediate of [false, true])
it.each([undefined, 16, 8])(`preserves interpolated MIFF samples (sync, intermediate=${intermediate}, depth=%s)`, async depth => {
    const files = new Map<string, Uint8Array>();

    const operation = ["xc:#1e423966", "xc:#b56a9287", "-morph", "2", "-delete", "0,2,3",
        ...(depth === undefined ? [] : ["-depth", String(depth)]), "-define", "quantum:format=unsigned"];
    const destination = "/out.miff";
    const args = [...operation, ...(intermediate ? ["-write", destination, "null:"] : [destination])];

    const stderr = "";
    const result = runConvertCliSync(args, files);
    expect(result.exitCode, stderr).toBe(0);
    const output = files.get("/out.miff")!;
    const header = new TextDecoder().decode(output.subarray(0, output.indexOf(26)));
    expect(header).toContain(`depth=${depth ?? 16}\n`);
    const expected = depth === 8 ? "50504f4f57577171" : "50a64fa557017171";
    const decoded = decodeImage(output);
    const samples = decoded.data16 ?? Uint16Array.from(decoded.data, value => value * 257);
    expect([...samples]).toEqual(Array.from({ length: 4 }, (_, index) => Buffer.from(expected, "hex").readUInt16BE(index * 2)));

});
