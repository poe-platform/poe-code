import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI recordings: opaque RGBA16 PAM, black background.
// The 8-bit hashes retain the previously matching byte-rendered output.
const cases = [
    { direction: "vertical", stroke: "white", hashes: [
        "3dccbb8e002fdfce7568adec84ce5fcb77aff0906ca08dc61fb763ba0fbd1dd3",
        "a460a0cc07b7d3e05eb13c20806d94e68cdd5ddd8a79547a6de63978a1a372b8"
    ] },
    { direction: "diagonal", stroke: "white", hashes: [
        "0865ac3b64c70d74c0edaa54a75bcf9970c46da2c53de6b3f7b9ea2b0bbdc9ab",
        "fb83d232eac81429d170e7eed99c76c87a9eab9c93503aa60fef9ba1b1ba0c00"
    ] },
    { direction: "diagonal", stroke: "#ffffff80", hashes: [
        "899955ae9624ac4b2c6b26c0868a8eb9d3786224de4275da87b732f7307716c0",
        "80b007bd9df9d0882785568c572dc1b9cd2187c617ec1ce460e342c25788f886"
    ] }
];

for (const mode of ["map", "retained"]) for (const depth of [8, 16]) {
    it.each(cases)(`${mode}: renders $direction Hough lines with $stroke at depth ${depth}`, async ({ direction, stroke, hashes }) => {
        const header = new TextEncoder().encode("P7\nWIDTH 65\nHEIGHT 49\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
        const input = new Uint8Array(header.length + 65 * 49 * 8);
        input.set(header);
        for (let y = 0; y < 49; y++) for (let x = 0; x < 65; x++) {
            const offset = header.length + (y * 65 + x) * 8;
            if (direction === "vertical" ? x === 32 : x === y) input.fill(255, offset, offset + 6);
            input.fill(255, offset + 6, offset + 8);
        }
        const args = ["/in.pam", "-background", "black", "-stroke", stroke, "-fill", "none",
            "-strokewidth", "1", "-hough-lines", "3x3+49", "-depth", String(depth), "-endian", "MSB", "RGBA:/out.raw"];
        let output: Uint8Array;
        if (mode === "map") {
            const files = new Map([["/in.pam", input]]);
            expect(runMagickCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            output = files.get("/out.raw")!;
        } else {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.pam", input);
            const argumentValues = createCommandArguments(args);
            let stderr = "";
            const result = await createMagickCommand().execute({
                command: "magick", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            expect(stderr).toBe("");
            expect(result.exitCode).toBe(0);
            output = await readFuseFile(fs, "/out.raw");
        }
        expect(output).toHaveLength(65 * 49 * 4 * depth / 8);
        if (direction === "vertical" && depth === 16) {
            // A 1/16 edge sample rounds to 4096, not the expanded byte value 4112.
            const samples = new DataView(output.buffer, output.byteOffset, output.byteLength);
            expect([0, 1, 2, 3].map(channel => samples.getUint16(33 * 8 + channel * 2))).toEqual([4096, 4096, 4096, 65535]);
        }
        expect(createHash("sha256").update(output).digest("hex")).toBe(hashes[depth === 8 ? 0 : 1]);
    });
}
