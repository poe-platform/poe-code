import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "../../../tests/fixtures/media/miff-paper-fixtures.json" with { type: "json" };

    it.each(fixtures)(`sync: reads native MIFF paper metadata: $name`, async ({ miff, stdout, rgbaHash }) => {
        const input = Buffer.from(miff, "base64");

        const files = new Map<string, Uint8Array>([["/in.miff", input]]);
        const args = ["/in.miff", "-depth", "8", "-write", "rgba:/out.raw", "-format", "%wx%h|%g", "info:"];

        const result = runConvertCliSync(args, files);
        expect({ ...result, stderr: result.stderr }).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.stdout).toBe(stdout);
        const pixels = files.get("/out.raw")!;
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(rgbaHash);
    });
