import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
    Buffer.from("3060b080a04020e0802050b0c01030607733bb90808020c0", "hex")
]);
// ImageMagick 7.1.2-35 Q16-HDRI: in.pam <options> -negate -depth 8 rgba:out.
const sheared = "423319005b888b00569f940020382c00185a4e004d7326006060a80000000000";
const regional = "394251805fbfdf1f7fdfaf4f3b3c3c604b376090626223c0";

    it.each([
        { name: "clears the region after nonzero shear", options: ["-region", "2x1+1+0", "-shear", "20x0"], rgba: sheared },
        { name: "shears without a region", options: ["-shear", "20x0"], rgba: sheared },
        { name: "preserves the region without shear", options: ["-region", "2x1+1+0"], rgba: regional },
        { name: "preserves the region after identity shear", options: ["-region", "2x1+1+0", "-shear", "0x0"], rgba: regional }
    ])(`$name (sync)`, async ({ options, rgba }) => {
        const keep = Buffer.from("KEEP");

        const files = new Map<string, Uint8Array>([["/in.pam", input], ["/out", keep]]);

        const args = ["/in.pam", ...options, "-negate", "-depth", "8", "rgba:/out"];
        let stderr = "";
        const result = runConvertCliSync(args, files);
        stderr += result.stderr;
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(rgba);
    });
