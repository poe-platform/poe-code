import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: absent alpha is opaque for bare a,
// but qualified u.a samples red. Deactivated alpha remains addressable.

    for (const { input, alpha, qualified } of [
        { input: ["xc:#123456"], alpha: "1", qualified: "0.0705882" },
        { input: ["xc:#123456", "-alpha", "off"], alpha: "1", qualified: "0.0705882" },
        { input: ["xc:#12345678", "-alpha", "off"], alpha: "1", qualified: "0.0705882" },
        { input: ["xc:#12345678"], alpha: "0.470588", qualified: "0.470588" },
        { input: ["xc:#12345678", "-alpha", "deactivate"], alpha: "0.470588", qualified: "0.470588" }
    ]) {
        it.each([
            { operation: ["-format", "%[fx:a]|%[fx:u.a]|%[fx:r]", "info:/out"], expected: `${alpha}|${qualified}|0.0705882`, text: true },
            { operation: ["-fx", "a", "-depth", "8", "rgb:/out"], expected: alpha === "1" ? "ffffff" : "787878", text: false },
            { operation: ["-fx", "u.a", "-depth", "8", "rgb:/out"], expected: qualified === "0.0705882" ? "121212" : "787878", text: false }
        ])(`sync: ${input.join(" ")} $operation`, async ({ operation, expected, text }) => {
            const args = [...input, ...operation];
            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(args, files);
            expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = files.get("/out")!;
            expect(text ? new TextDecoder().decode(output) : Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
