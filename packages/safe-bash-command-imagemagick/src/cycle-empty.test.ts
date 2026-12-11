import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const ppm = Uint8Array.from(Buffer.from("UDYKNCAxCjI1NQrwCiE0zFMgU+r7zSA=", "base64"));
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAMAAADO4v//AAAADFBMVEXwCiE0zFMgU+r7zSBCy93vAAAADUlEQVR4nGNgYGRiBgAADwAHhI6ZbQAAAABJRU5ErkJggg==", "base64"));

    it.each([
        { args: ["-cycle", "0", "/p.png"], exitCode: 1 },
        { args: ["-cycle", "1", "/a.ppm"], exitCode: 1 },
        { args: ["/a.ppm", "(", "-cycle", "1", ")"], exitCode: 1 },
        { args: ["/a.ppm", "-cycle", "0"], exitCode: 0 }
    ])(`sync checks the current image list for $args`, async ({ args, exitCode }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/a.ppm", ppm], ["/p.png", png], ["/out", original]]);

        const argv = [...args, "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        const output = files.get("/out")!;
        expect(result.exitCode).toBe(exitCode);
        expect(output).toEqual(exitCode ? original : Uint8Array.from(Buffer.from("f00a21ff34cc53ff2053eafffbcd20ff", "hex")));
        if (exitCode) expect(result.stderr).toContain("no images found for operation '-cycle'");
    });
