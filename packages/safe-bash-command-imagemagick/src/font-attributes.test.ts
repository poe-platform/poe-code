import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { runMagickCli, runMagickCliSync } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
const settings = [["-weight", "Bold"], ["-weight", "700"], ["-style", "Italic"], ["-family", "Arial"]];

    it.each(settings)(`accepts %s %s without changing explicit-font annotation (sync)`, async (...setting) => {
        const files = new Map([["/font.ttf", font]]);

        const run = async (options: string[]) => {
            const args = ["-size", "200x60", "xc:white", "-font", "/font.ttf", "-pointsize", "24", ...options,
                "-annotate", "+20+40", "Hello", "/out.png"];
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            return decodeImage(files.get("/out.png")!);
        };
        const baseline = await run([]);
        const actual = await run(setting);
        expect([actual.width, actual.height]).toEqual([200, 60]);
        expect(actual.data).toEqual(baseline.data);
        expect(actual.data.some(value => value === 0)).toBe(true);
    });

    it.each(["-weight", "-style", "-family"])(`rejects missing %s argument (sync)`, async option => {
        const files = new Map([["/out.png", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:white", option, "/out.png"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain(`missing argument '${option}'`);
        expect(new TextDecoder().decode(files.get("/out.png")!)).toBe("KEEP");
    });

it.each(["convert", "mogrify", "montage"])("accepts font attributes with fallback glyphs in %s", async command => {
    const files = new Map<string, Uint8Array>();
    expect((await runMagickCli(["-size", "30x20", "xc:white", "/in.png"], files)).exitCode).toBe(0);
    const result = await runMagickCli([command, ...settings.flat(), "+weight", "+style", "+family",
        ...(command === "mogrify" ? ["-annotate", "+2+12", "Hi", "/in.png"] : ["/in.png", "-annotate", "+2+12", "Hi", "/out.png"])], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(decodeImage(files.get(command === "mogrify" ? "/in.png" : "/out.png")!).data.some(value => value === 0)).toBe(true);
});
