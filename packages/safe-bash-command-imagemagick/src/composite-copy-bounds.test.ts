import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-31 Q16-HDRI, raw RGBA8 output.

    for (const subcommand of [false, true])
    it.each([
        { options: ["-gravity", "center"], hex: "204060802040608020406080aabbcc40aabbcc4020406080204060802040608020406080" },
        { options: ["-geometry", "+1+0"], hex: "20406080aabbcc40aabbcc40204060802040608020406080204060802040608020406080" }
    ])(`sync, composite subcommand=${subcommand}: $options preserves pixels outside Copy`, async ({ options, hex }) => {
        const files = new Map<string, Uint8Array>();
        for (const [path, width, height, pixel] of [
            ["/base.pam", 3, 3, [32, 64, 96, 128]],
            ["/overlay.pam", 2, 1, [170, 187, 204, 64]]
        ] as const) files.set(path, Buffer.concat([
            Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
            Buffer.from(Array.from({ length: width * height }, () => [...pixel]).flat())
        ]));

        const base = ["/base.pam"];
        const overlay = ["/overlay.pam"];
        const argv = subcommand
            ? ["composite", ...overlay, ...base, ...options, "-compose", "Copy", "-depth", "8", "rgba:/out"]
            : [...base, ...overlay, ...options, "-compose", "Copy", "-composite", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
