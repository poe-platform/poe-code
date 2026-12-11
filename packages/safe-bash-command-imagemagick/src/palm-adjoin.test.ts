import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: two 16x2 frames, linked in four-byte units.
const single = "00100002000240000100000000ff000000000000";
const joined = "00100002000240000100000500ff000000000000" + single;

    for (const destination of ["file", "stdout", "-write", "+write", "split", "pattern"] as const) {
        it(`sync ${destination} preserves Palm records and their links`, async () => {
            const files = new Map<string, Uint8Array>();

            const target = destination === "stdout" ? "PALM:-" : destination === "pattern" ? "/out-%d.palm" : "/out.palm";
            const args = ["-size", "16x2", "xc:black", "xc:white", "-depth", "8",
                ...(destination === "split" ? ["+adjoin"] : []),
                ...(destination === "-write" || destination === "+write" ? [destination, target, "null:"] : [target])];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
            const read = async (path: string) => Buffer.from(files.get(path)!).toString("hex");
            if (destination === "split" || destination === "pattern") {
                expect(await read("/out-0.palm")).toBe(single);
                expect(await read("/out-1.palm")).toBe(single);
                expect(files.has("/out.palm")).toBe(false);
            } else if (destination === "stdout") expect(output.toString("hex")).toBe(joined);
            else expect(await read("/out.palm")).toBe(joined);
            if (destination !== "stdout") expect(output.length).toBe(0);
        });
    }
