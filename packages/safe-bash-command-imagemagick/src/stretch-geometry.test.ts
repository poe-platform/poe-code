import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./stretch-geometry-fixtures.json" with { type: "json" };

    it.each(fixtures.cases)(`sync: native $operation geometry $argument`, async ({ operation, argument, rgba }) => {
        const input = Uint8Array.from(Buffer.from(fixtures.input, "base64"));
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", operation, argument, "PNG32:/out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        expect(decodeImage(output).data).toEqual(Uint8Array.from(Buffer.from(rgba, "base64")));
    });
