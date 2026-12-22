import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { ImageByteStorage, RgbaImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";

import { encodeBrfFromStorage, encodeBrfImage } from "./brf-output.js";
import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI recordings, including odd-width partial cells.
const cases = [
    {
        "width": 4,
        "height": 4,
        "pixels": "d32162388ae68dff166811f0166811f0166811f01007f5801007f580d3216238d3216238d32162388ae68dff166811f08ae68dff166811f01007f5801007f580",
        "brf": "Width: 4\nHeight: 4\n\nZ$\n C\n",
        "brfNoAlpha": "Width: 4\nHeight: 4\n\n()\n@C\n",
        "pbm": "50340a3420340ab0f0d070"
    },
    {
        "width": 9,
        "height": 8,
        "pixels": "d32162388ae68dff166811f0166811f01007f580d3216238d32162388ae68dff166811f08ae68dff166811f01007f5801007f580d32162388ae68dff8ae68dff166811f01007f580166811f01007f580d3216238d32162388ae68dff166811f0166811f01007f580d32162381007f580d32162388ae68dff8ae68dff166811f01007f5801007f580d32162388ae68dffd32162388ae68dff166811f0166811f01007f580d3216238d32162388ae68dff166811f08ae68dff166811f01007f5801007f580d32162388ae68dff8ae68dff166811f01007f580166811f01007f580d3216238d32162388ae68dff166811f0166811f01007f580d32162381007f580d32162388ae68dff8ae68dff166811f01007f5801007f580d32162388ae68dff",
        "brf": "Width: 10\nHeight: 8\n\nLG_LL\nL-@AB\nBG\"1A\n",
        "brfNoAlpha": "Width: 10\nHeight: 8\n\n\\)X=K\nQ\\7+L\nGGGH1\n",
        "pbm": "50340a3920380abe807980f780cf00be807980f780cf00"
    }
];

for (const mode of ["buffered", "sync", "retained"] as const) {
    for (const rgba of [false, true]) for (const alpha of ["default", "off", "on", "opaque"]) {
        it.each(cases)(`matches native BRF and PBM for $width x $height (${mode}, rgba=${rgba}, alpha=${alpha})`, async ({ width, height, pixels, brf, brfNoAlpha, pbm }) => {
            const samples = Buffer.from(pixels, "hex");
            const input = Buffer.concat([
                Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${rgba ? 4 : 3}\nMAXVAL 255\nTUPLTYPE RGB${rgba ? "_ALPHA" : ""}\nENDHDR\n`),
                rgba ? samples : samples.filter((_, index) => index % 4 !== 3)
            ]);
            const files = new Map<string, Uint8Array>([["/in.pam", input]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            if (mode === "retained") await writeFuseFile(fs, "/in.pam", input);
            const args = ["/in.pam", ...(alpha === "default" ? [] : ["-alpha", alpha]), "-set", "label", "Sample", "-repage", "9x8+1+2", "-write", "brf:/out.brf", "pbm:/out.pbm"];
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
            const active = alpha === "default" ? rgba : alpha !== "off";
            const output = mode === "retained" ? await readFuseFile(fs, "/out.brf") : files.get("/out.brf")!;
            expect(Buffer.from(output).toString()).toBe("Title: Sample\nX: 1\nY: 2\n" + (active ? brf : brfNoAlpha));
            const bitmap = mode === "retained" ? await readFuseFile(fs, "/out.pbm") : files.get("/out.pbm")!;
            expect(Buffer.from(bitmap).toString("hex")).toBe(pbm);
        });
    }
}

it("keeps alpha BRF reads bounded across chunk boundaries and partial cells", async () => {
    const width = 2051, height = 7;
    const image: RgbaImage = { width, height, hasAlpha: true, channels: 2, depth: "uchar", space: "b-w", format: "raw", density: 72,
        data: Uint8Array.from({ length: width * height * 4 }, (_, index) => index % 4 === 3 || Math.floor(index / 4) % 7 < 3 ? 255 : 0) };
    let reads = 0;
    const storage: ImageByteStorage = {
        allocate() { throw new Error("BRF must not allocate storage"); },
        async write() { throw new Error("BRF must not mutate its source"); },
        async read(position, length) {
            expect(position).toBeGreaterThanOrEqual(0);
            expect(position + length).toBeLessThanOrEqual(image.data.length);
            expect(length).toBeLessThanOrEqual(8192);
            reads++;
            return image.data.slice(position, position + length);
        }
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeBrfFromStorage({ ...image, position: 0 }, storage, new AbortController().signal)) chunks.push(chunk);
    expect(reads).toBeGreaterThan(3);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encodeBrfImage(image)));
});
