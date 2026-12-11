import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";

import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runCompareCli, runCompareCliSync, runMagickCli } from "./index.js";

for (const options of [["-bogus"], ["-channel", "bogus"]]) {
    it(`rejects ${options.join(" ")} before producing a metric or output`, async () => {
        const images = await Promise.all(["red", "blue"].map(background =>
            sharp({ create: { width: 1, height: 1, channels: 4, background } }).png().toBuffer()));
        const files = new Map([["a.png", images[0]!], ["b.png", images[1]!]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [name, bytes] of files) await writeFuseFile(filesystem, `/${name}`, bytes);
        const args = [...options, "a.png", "b.png", "diff.png"];
        for (const result of [
            await runCompareCli(args, files),
            await runCompareCli(args, { filesystem:filesystem, cwd: "/" }),
            runCompareCliSync(args, files),
            await runMagickCli(["compare", ...args], files)
        ]) {
            expect(result.exitCode).toBe(2);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain(`option '${options[0]}'`);
        }
        expect(files.has("diff.png")).toBe(false);
        await expect(readFuseFile(filesystem, "/diff.png")).rejects.toThrow();

    });
}

it("rejects unsupported options before reading input images", async () => {
    expect(await runCompareCli(["-bogus", "missing.png", "missing.png", "null:"], new Map()))
        .toMatchObject({ exitCode: 2, stderr: "compare: unrecognized option '-bogus'\n" });
});
