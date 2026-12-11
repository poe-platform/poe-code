import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-summary-fixtures.json" with { type: "json" };

// Dimensions and color counts checked against native ImageMagick 7.1.2.

    for (const name of ["linear-rgb.png", "gray.png"]) {
        it.each([
            { options: [], summary: true, resized: false },
            { options: ["-ping"], summary: true, resized: false },
            { options: ["+ping"], summary: true, resized: true },
            { options: ["-ping", "-format", "%w %h %G"], resized: false },
            { options: ["-format", "%w %h"], resized: true },
            { options: ["+ping", "-format", "%w %h"], resized: true },
            { options: ["-format", "%w %h %k"], resized: true, pixels: true },
            { options: ["-ping", "+ping", "-format", "%w %h %k"], resized: true, pixels: true },
            { options: ["+ping", "-ping", "-format", "%w %h %G"], resized: false }
        ])(`respects inline resize read mode (sync, ${name}): $options`, async ({ options, summary, resized, pixels }) => {
            const fixture = fixtures.find(fixture => fixture.name === name)!;
            const bytes = new Uint8Array(Buffer.from(fixture.base64, "base64")), original = bytes.slice();
            const path = `/${name}`, filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const files = new Map([[path, bytes]]);
            await writeFuseFile(filesystem, path, bytes);
            const args = [...options, `${path}[16x16!]`];

            const result = runIdentifyCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            if (summary) {
                if (resized) expect(result.stdout).toContain("16x16+0+0");
                else expect(result.stdout).toBe(`${path}[16x16!] ${fixture.summary} 0.000u 0:00.000\n`);
            } else {
                const sourceSize = name === "gray.png" ? "70 46 70x46" : "32 32 32x32";
                expect(result.stdout).toBe(resized ? `16 16${pixels ? " 256" : ""}` : sourceSize);
            }
            expect(bytes).toEqual(original);
            expect(await readFuseFile(filesystem, path)).toEqual(original);
        });
    }
