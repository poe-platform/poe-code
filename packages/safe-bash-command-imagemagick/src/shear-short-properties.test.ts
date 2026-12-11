import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: -size 6x4 xc:red -background black -shear GEOMETRY -depth 8 rgb:-.

    it.each([
        { geometries: ["%wx15", "%[fx:w]x15", "6x15"], height: 5, hash: "9c9ce1bcc798d3a339dc7e2abe46cbf4c3c6c6dfbd3a706dafdab1fcbd920cc5" },
        { geometries: ["%hx15", "%[fx:h]x15", "4x15"], height: 6, hash: "ac14311889ff743060ff216f8bd8289b7ab1614fc4302e44e8a78f402b6d04a7" }
    ])(`expands short shear properties to native RGB pixels (sync, height=$height)`, async ({ geometries, height, hash }) => {
        for (const geometry of geometries) {
            const files = new Map<string, Uint8Array>();

            const options = ["-background", "black", "-shear", geometry];
            const args = ["-size", "6x4", "xc:red", ...options, "PNG24:/out.png"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode, `${geometry}: ${result.stderr}`).toBe(0);
            const output = decodeImage(files.get("/out.png")!);
            expect([output.width, output.height]).toEqual([6, height]);
            const rgb = output.data.filter((_, index) => index % 4 !== 3);
            expect(createHash("sha256").update(rgb).digest("hex"), geometry).toBe(hash);
        }
    });

    it(`expands short shear properties using each image's current dimensions (sync)`, async () => {
        const outputs = [];
        for (const short of [false, true]) {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", "6x4", "xc:red", "(", "-size", "9x7", "xc:blue", ")", "-background", "black",
                "-shear", short ? "%wx15" : "%[fx:w]x15", "-shear", short ? "10x%h" : "10x%[fx:h]", "+append", "PNG24:/out.png"];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            const output = decodeImage(files.get("/out.png")!);
            outputs.push({ width: output.width, height: output.height, data: output.data });
        }
        expect(outputs[1]).toEqual(outputs[0]);
    });
