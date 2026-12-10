import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-print-size-fixtures.json" with { type: "json" };
import { identifyVerboseFormat } from "./identify-verbose.js";

// libvips/libvips eef6e64bb3d956be6c3757873fa3e0631b65cd3e,
// test/test-suite/images/4bit.tif (SHA256 f213d6c642c23d4c2480859775ccf35528e9b3349fc1953a0ecc865a72c13769).
// Controls change only TIFF resolution tags. Expected values: ImageMagick 7.1.2-32.
for (const route of ["command", "retained", "async", "sync"]) {
  for (const ping of [false, true]) for (const override of [false, true]) {
    it.each([
        ["input.tif", "9.03317x0.141143", "PixelsPerCentimeter"],
        ["dpi.tif", "9.03317x0.141143", "PixelsPerInch"],
        ["anisotropic.tif", "2.56x0.02", "PixelsPerInch"],
        ["fractional-density.tif", "5.97333x0.0466667", "PixelsPerInch"],
        ["tiny-density.tif", "2.56e+06x20000", "PixelsPerInch"],
        ["large-density.tif", "0.000256x2e-06", "PixelsPerInch"],
        ["undefined-unit.tif", "9.03317x0.141143", "Undefined"],
        ["missing-x.tif", undefined, "PixelsPerCentimeter"],
        ["missing-y.tif", undefined, "PixelsPerCentimeter"],
        ["zero-x.tif", undefined, "PixelsPerCentimeter"],
        ["invalid-x.tif", undefined, "PixelsPerCentimeter"],
        ["invalid-y.tif", undefined, "PixelsPerCentimeter"],
        ["zero-y.tif", undefined, "PixelsPerCentimeter"],
        ["zero-both.tif", undefined, "PixelsPerCentimeter"],
        ["no-density.tif", undefined, "Undefined"]
    ] as const)(`reports physical print size for %s (${route}, ping=${ping}, override=${override})`, async (name, size, unit) => {
        const bytes = Uint8Array.from(Buffer.from(fixtures[name], "base64")), original = bytes.slice();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, `/${name}`, bytes);
        const args = [...(ping ? ["-ping"] : []), ...(override ? ["-density", "100x200"] : []), "-verbose", `/${name}`], files = new Map([[`/${name}`, bytes]]);
        let result;
        if (route === "sync") result = runIdentifyCliSync(args, files);
        else if (route !== "command") result = await runIdentifyCli(args, route === "async" ? files : { filesystem: fs, cwd: "/" });
        else {
            const command = createIdentifyCommand(), argumentValues = createCommandArguments(args);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
                stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
            });
            result = { ...status, stdout, stderr };
        }
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        if (override || size) expect(result.stdout).toContain(`  Print size: ${override ? "2.56x0.02" : size}\n`);
        else expect(result.stdout).not.toContain("Print size:");
        if (size) expect(result.stdout).toContain(`  Units: ${unit}\n`);
        expect(result.stdout).toContain("  Geometry: 256x4+0+0\n");
        if (name === "anisotropic.tif") expect(result.stdout).toContain("  Resolution: 100x200\n");
        expect(result.stdout).toContain("signature: 37953a0af51b0c5fe7a4e11bfe703b2c06151c2a88d4b89e9917c0357fefcc8f");
        expect(bytes).toEqual(original);
        expect(await readFuseFile(fs, `/${name}`)).toEqual(original);
    });
  }
}

it.each([undefined, { x: 0, y: 100 }, { x: 100, y: 0 }, { x: -1, y: 100 }, { x: NaN, y: 100 }, { x: 100, y: Infinity }])(
    "omits print size for missing or invalid resolution %j", resolution => {
        expect(identifyVerboseFormat({ width: 256, height: 4, format: "tiff", channels: 1, space: "b-w", depth: "uchar", density: 72, hasAlpha: false,
            ...(resolution ? { resolution: { ...resolution, unit: "inch" } } : {})
        }, "1.0")).not.toContain("Print size:");
    }
);
