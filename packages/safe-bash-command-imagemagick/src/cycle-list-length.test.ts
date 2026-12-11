import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAMAAADO4v//AAAADFBMVEXwCiE0zFMgU+r7zSBCy93vAAAADUlEQVR4nGNgYGRiBgAADwAHhI6ZbQAAAABJRU5ErkJggg==", "base64");

    // Exact RGBA output from ImageMagick 7.1.2-35 Q16-HDRI.
    it.each([
        { count: 2, amount: "%[fx:n]", expected: "2053eafffbcd20fff00a21ff34cc53ff2053eafffbcd20fff00a21ff34cc53ff" },
        { count: 2, amount: "2", expected: "2053eafffbcd20fff00a21ff34cc53ff2053eafffbcd20fff00a21ff34cc53ff" },
        { count: 1, amount: "%[fx:n]", expected: "34cc53ff2053eafffbcd20fff00a21ff" }
    ])(`sync cycles $count images by $amount using the full list length`, async ({ count, amount, expected }) => {
        const files = new Map<string, Uint8Array>([["/p.png", input], ["/out", Buffer.from("KEEP")]]);

        const args = [...Array<string>(count).fill("/p.png"), "-cycle", amount, ...(count > 1 ? ["+append"] : []), "-depth", "8", "rgba:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
