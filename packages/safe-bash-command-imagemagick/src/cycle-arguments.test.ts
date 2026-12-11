import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const input = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAMAAADO4v//AAAADFBMVEX/AAAA/wAAAP///wDWAo97AAAADUlEQVR4nGNgYGRiBgAADwAHhI6ZbQAAAABJRU5ErkJggg==", "base64"));
const palette = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];

    // Native ImageMagick validates geometry, then reads its leading decimal integer.
    it.each([
        ["1", 1], ["2", 2], ["-1", -1], ["1e1", 1], ["1.5", 1], ["1x2", 1],
        ["0b10", undefined], ["invalid", undefined], ["", undefined]
    ] as const)(`sync parses -cycle %j without damaging existing output`, async (argument, shift) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/input.png", input], ["/out.png", original]]);

        const args = ["/input.png", "-cycle", argument, "/out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        const output = files.get("/out.png")!;
        if (shift === undefined) {
            expect(output).toEqual(original);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("invalid argument for option '-cycle'");
        } else {
            expect(result.exitCode, stderr).toBe(0);
            expect([...decodeImage(output).data]).toEqual(palette.flatMap((_, index) => palette[(index + shift + 4) % 4]!));
        }
    });
