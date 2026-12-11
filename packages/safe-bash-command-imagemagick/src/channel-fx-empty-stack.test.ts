import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["red=>blue", "red<=>blue", "red;green;blue"])(`rejects channel-fx before an image without overwriting output (sync): %s`, async expression => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.png", original]]);

        const args = ["-channel-fx", expression, "xc:#12345678", "PNG32:/out.png"];
        let stderr = "";
        const result = runMagickCliSync(args, files);
        stderr += result.stderr;
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("no images found");
        expect(stderr).toContain("-channel-fx");
        expect(files.get("/out.png")).toEqual(original);
    });
