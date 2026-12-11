import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runCompareCli, runCompareCliSync } from "./index.js";

const invalid = ["bogus", "NaN", "Infinity", "12bogus", ""];
const valid = ["0", "10", "1e2", "0%", "10%"];

it("rejects invalid compare fuzz and preserves numeric and percent tolerances", async () => {
    const images = await Promise.all(["red", "blue"].map(background =>
        sharp({ create: { width: 1, height: 1, channels: 3, background } }).png().toBuffer()));
    const files = new Map([["a.png", images[0]!], ["b.png", images[1]!]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, bytes] of files)
        await writeFuseFile(filesystem, `/${name}`, bytes);
    for (const fuzz of [...invalid, ...valid]) {
        const args = ["-fuzz", fuzz, "a.png", "b.png", "null:"];
        const results = [runCompareCliSync(args, files), await runCompareCli(args, files),
            await runCompareCli(args, { filesystem:filesystem, cwd: "/" })];
        for (const result of results) {
            expect(result.exitCode).toBe(invalid.includes(fuzz) ? 2 : 1);
            if (invalid.includes(fuzz)) {
                expect(result.stdout).toBe("");
                expect(result.stderr).toContain(`invalid argument for option '-fuzz': ${fuzz}`);
            }
        }
    }
});

for (const metric of ["AE", "PDC", "FUZZ"]) {
    for (const { red, fuzz, equal } of [
        { red: 113, fuzz: "5%", equal: true },
        { red: 113, fuzz: "0%", equal: false },
        { red: 118, fuzz: "5%", equal: true },
        { red: 119, fuzz: "5%", equal: false },
        { red: 113, fuzz: "-5%", equal: true },
        { red: 113, fuzz: "3276.75", equal: true }
    ]) {
        it(`matches ${metric} combined fuzz tolerance: red=${red}, fuzz=${fuzz}`, async () => {
            const images = await Promise.all([100, red].map(r =>
                sharp({ create: { width: 1, height: 1, channels: 3, background: { r, g: 100, b: 100 } } }).png().toBuffer()));
            const files = new Map([["a.png", images[0]!], ["b.png", images[1]!]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [name, bytes] of files) await writeFuseFile(filesystem, `/${name}`, bytes);
            const args = ["-metric", metric, "-fuzz", fuzz, "a.png", "b.png", "null:"];
            const results = [runCompareCliSync(args, files), await runCompareCli(args, files),
                await runCompareCli(args, { filesystem:filesystem, cwd: "/" })];
            for (const result of results) {
                expect(result.exitCode).toBe(equal ? 0 : 1);
                if (equal) expect(result.stderr.trim()).toBe("0 (0)");
            }
        });
    }
}
