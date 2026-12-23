import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runCompositeCli } from "./index.js";
import reference from "./composite-stereo-alpha.json" with { type: "json" };

for (const route of ["map", "retained"] as const) {
    it.each(reference.cases)(`${route}: composite active alpha $name`, async ({ args, exitCode, hex }) => {
        const files = new Map(Object.entries(reference.inputs).map(([path, data]) => [path, Buffer.from(data, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (route === "retained") for (const [path, data] of files) await writeFuseFile(filesystem, path, data);

        const result = await runCompositeCli(args, route === "map" ? files : { filesystem, cwd: "/" });
        expect(result.exitCode).toBe(exitCode);
        expect(result.stdout).toBe("");
        if (exitCode) expect(result.stderr).toContain("left and right image sizes differ");
        else expect(result.stderr).toBe("");
        const output = route === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
}
