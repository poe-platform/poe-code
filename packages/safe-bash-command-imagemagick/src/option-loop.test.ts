import { expect, it } from "vitest";
import { readImageMetadata } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35: 5 plays writes 4 repeats, 1 omits the extension,
// and 0 writes an infinite repeat count, with either spelling of the option.

    it.each([
        { name: "finite option", setting: ["-set", "option:loop", "5"], loop: 5 },
        { name: "single play option", setting: ["-set", "option:loop", "1"], loop: 1 },
        { name: "infinite option", setting: ["-set", "option:loop", "0"], loop: 0 },
        { name: "finite direct option", setting: ["-loop", "5"], loop: 5 },
        { name: "single play direct option", setting: ["-loop", "1"], loop: 1 },
        { name: "infinite direct option", setting: ["-loop", "0"], loop: 0 },
        { name: "option before input", setting: ["-set", "option:loop", "5"], loop: 5, before: true },
        { name: "expanded option", setting: ["-set", "option:loop", "%[fx:n+3]"], loop: 5 },
    ])(`sync: $name controls GIF repeats`, async ({ setting, loop, before }) => {
        const files = new Map<string, Uint8Array>();

        const inputs = ["xc:red", "xc:blue"];
        const args = [...(before ? [...setting, ...inputs] : [...inputs, ...setting]), "-write", "copy.gif", "gif:-"];

        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const copy = files.get("copy.gif")!;
        const stdout = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        for (const bytes of [copy, stdout]) {
            const extension = Buffer.from(bytes).indexOf("NETSCAPE2.0");
            if (loop === 1) expect(extension).toBe(-1);
            else {
                expect(extension).toBeGreaterThan(-1);
                expect([...bytes.subarray(extension + 11, extension + 16)]).toEqual([3, 1, loop === 0 ? 0 : loop - 1, 0, 0]);
            }
            expect(readImageMetadata(bytes)).toMatchObject({ pages: 2, delay: [0, 0] });
        }
    });
