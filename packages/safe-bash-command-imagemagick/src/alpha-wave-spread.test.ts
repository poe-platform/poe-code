import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI separated alpha bytes.

    it.each([
        { operator: ["-wave", "1x4"], alpha: "Disassociate", expected: "00".repeat(20) },
        { operator: ["-wave", "0x4"], alpha: "Disassociate", expected: "00".repeat(12) },
        { operator: ["-seed", "17", "-spread", "2"], alpha: "Disassociate", expected: "00".repeat(12) },
        { operator: [], alpha: "Disassociate", expected: "66".repeat(12) },
        { operator: ["-roll", "+1+1"], alpha: "Disassociate", expected: "00".repeat(12) },
        { operator: ["-wave", "0x4"], alpha: "On", expected: "66".repeat(12) },
        { operator: ["-seed", "17", "-spread", "2"], alpha: "On", expected: "66".repeat(12) },
    ])(`sync: alpha $alpha through $operator`, async ({ operator, alpha, expected }) => {
        const input = Uint8Array.from([...new TextEncoder().encode("P6\n4 3\n255\n"),
            ...Array.from({ length: 36 }, (_, i) => (37 * i + 11) % 256)]);
        const argv = ["in.ppm", "-alpha", "set", "-channel", "A", "-evaluate", "set", "40%", "+channel",
            "-alpha", alpha, ...operator, "-channel", "A", "-separate", "+channel", "-depth", "8", "gray:out"];
        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["out", keep], ["in.ppm", input]]);

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(files.get("out")!).toString("hex")).toBe(expected);
    });
