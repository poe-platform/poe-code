import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./level-colors-fixtures.json" with { type: "json" };

    it.each(fixtures.cases)(`sync: $name matches native endpoint mapping`, async ({ source, args, depth, pixels }) => {
        const input = Buffer.from(fixtures.inputs[source as keyof typeof fixtures.inputs], "base64");
        const files = new Map<string, Uint8Array>([["/input.png", input]]);

        for (const [name, bytes] of Object.entries(fixtures.inputs)) files.set(`/${name}.png`, Buffer.from(bytes, "base64"));

        const argv = ["/input.png", ...args, `PNG${depth === 16 ? 64 : 32}:/out.png`];
        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([...(depth === 16 ? output.data16! : output.data)]).toEqual(pixels);
    });
