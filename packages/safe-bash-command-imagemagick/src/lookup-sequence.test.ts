import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const operation of ["-clut", "-hald-clut"]) {
        it(`sync: ${operation} rejects a missing lookup without writing output`, async () => {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", "1x1", "xc:red", operation, "+append", "/out.png"];
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(`image sequence is required '${operation}'`);
            expect(files.has("/out.png")).toBe(false);
        });
    }

    it(`sync: -clut consumes the lookup and produces a blue pixel`, async () => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:red", "xc:blue", "-clut", "+append", "/out.png"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([1, 1]);
        expect([...output.data]).toEqual([0, 0, 255, 255]);
    });
