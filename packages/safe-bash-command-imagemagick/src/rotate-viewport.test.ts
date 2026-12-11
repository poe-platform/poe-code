import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

import fixtures from "./rotate-viewport-fixtures.json" with { type: "json" };

// Native ImageMagick PNG32 output, including page geometry and every RGBA sample.

    it.each(fixtures.cases)(`honors rotation viewport $args (sync)`, async ({ args: options, geometry, pixels }) => {
        const input = Buffer.from(fixtures.input, "base64");
        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", ...options, "PNG32:/output.png"];
        const stderr = "";
        const result = runMagickCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/output.png")!;
        expect((await runMagickCli(["identify", "-format", "%wx%h %g", "/output.png"], new Map([["/output.png", output]]))).stdout).toBe(geometry);
        expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(pixels);
    });
