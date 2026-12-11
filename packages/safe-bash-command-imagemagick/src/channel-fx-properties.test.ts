import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each(["%[label]", "%[option:route]", "r=>g"])(`expands channel-fx properties in sync: %s`, async expression => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI produces RGBA8 202080c0.

        const files = new Map<string, Uint8Array>();
        const args = ["xc:#204080c0", "-set", "option:route", "r=>g", "-set", "label", "r=>g", "-channel-fx", expression, "-depth", "8", "rgba:/out.rgba"];

        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out.rgba")!;
        expect(Buffer.from(output).toString("hex")).toBe("202080c0");
    });
