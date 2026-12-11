import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./sepia-intensity-fixtures.json" with { type: "json" };

    it.each(fixtures.cases)(`sync: matches native sepia with $method intensity`, async ({ method, rgba }) => {
        const input = Buffer.from(fixtures.input, "base64");
        const files = new Map([["in.png", input]]);

        // Reset after the operation to check that retained execution captures the setting.
        const argv = ["in.png", "-intensity", method, "-sepia-tone", "80%", "+intensity", "PNG32:out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual(rgba);
    });
