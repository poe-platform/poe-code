import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2 Q16-HDRI: only editable pixels acquire zero alpha.

    it.each([
        [["-region", "2x1+1+0"], "rgba", "f00a21ff34cc53002053ea00fbcd20ff"],
        [["-write-mask", "/mask.pgm"], "rgba", "f00a210034cc53ff2053ea00fbcd20ff"],
        [["-region", "2x1+1+0"], "rgb", "f00a2134cc532053eafbcd20"],
        [["-read-mask", "/mask.pgm"], "rgba", "f00a21ff34cc53ff2053eafffbcd20ff"],
        [["-region", "2x1+1+0", "+region"], "rgba", "f00a21ff34cc53ff2053eafffbcd20ff"],
    ] as [string[], string, string][])(`sync: %j %s`, async (options, coder, expected) => {
        const files = new Map<string, Uint8Array>([
            ["/a.ppm", Buffer.from("UDYKNCAxCjI1NQrwCiE0zFMgU+r7zSA=", "base64")],
            ["/mask.pgm", Buffer.from("UDUKNCAxCjI1NQoA/wD/", "base64")],
            ["/out", Buffer.from("KEEP")],
        ]);

        const args = ["/a.ppm", ...options, "-depth", "8", `${coder}:/out`];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(expected);
    });
