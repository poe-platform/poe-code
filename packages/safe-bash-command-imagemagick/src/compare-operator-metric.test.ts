import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference distortions.
const cases = [
    { name: "small RMSE retains significant digits", args: ["xc:red", "xc:#ff0010", "-metric", "RMSE", "-compare"], expected: "0.0362259" },
    { name: "explicit precision", args: ["xc:red", "xc:#ff0010", "-precision", "8", "-metric", "RMSE", "-compare"], expected: "0.036225899" },
    { name: "RMSE", args: ["xc:red", "xc:lime", "-metric", "RMSE", "-compare"], expected: "0.816497" },
    { name: "case-insensitive AE", args: ["xc:red", "xc:lime", "-metric", "aE", "-compare"], expected: "0.666667" },
    { name: "AE with fuzz", args: ["xc:red", "xc:#ff0001", "-metric", "AE", "-fuzz", "5%", "-compare"], expected: "0" },
    { name: "MAE", args: ["xc:red", "xc:lime", "-metric", "MAE", "-compare"], expected: "0.666667" },
    { name: "MSE", args: ["xc:red", "xc:lime", "-metric", "MSE", "-compare"], expected: "0.666667" },
    { name: "default metric", args: ["xc:red", "xc:lime", "-compare"], expected: "0.816497" },
    { name: "undefined metric", args: ["xc:red", "xc:lime", "-metric", "Undefined", "-compare"], expected: "0.816497" },
    { name: "identical inputs", args: ["xc:red", "xc:red", "-metric", "RMSE", "-compare"], expected: "0" },
    { name: "retains metric at operation time", args: ["xc:red", "xc:lime", "-metric", "AE", "-compare", "-metric", "RMSE"], expected: "0.666667" },
    { name: "unknown metric", args: ["xc:red", "xc:lime", "-metric", "invalid", "-compare"], error: "unrecognized metric type" }
];

for (const route of ["command", "retained", "buffered", "sync"] as const) {
    it.each(cases)(`${route}: pipeline metric $name`, async ({ args, expected, error }) => {
        const argv = [...args, "-format", "%[distortion]", "info:"];
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map<string, Uint8Array>();
        const argumentValues = createCommandArguments(argv);
        let stdout = "", stderr = "";
        const result = route === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : route === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, route === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        if ("stdout" in result) stdout = result.stdout;
        if ("stderr" in result) stderr = result.stderr;
        if (error) {
            expect(result.exitCode).not.toBe(0);
            expect(stderr).toContain(error);
            expect(stdout).toBe("");
        } else {
            expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
        }
    });
}

for (const retained of [false, true]) {
    it(`writes the difference image and preserves properties (retained=${retained})`, async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map<string, Uint8Array>();
        const input = retained ? { filesystem:filesystem, cwd: "/" } : files;
        const args = ["xc:red", "-set", "label", "reference", "xc:lime"];
        expect(await runMagickCli([...args, "-compare", "control.png"], input)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(await runMagickCli([...args, "-metric", "RMSE", "-compare", "-write", "diff.png", "-format", "%[distortion]|%l", "info:"], input))
            .toEqual({ exitCode: 0, stdout: "0.816497|reference", stderr: "" });
        const diff = retained ? await readFuseFile(filesystem, "/diff.png") : files.get("diff.png")!;
        const control = retained ? await readFuseFile(filesystem, "/control.png") : files.get("control.png")!;
        expect(diff).toEqual(control);
        expect(diff.length).toBeGreaterThan(0);
    });

    it(`rejects a missing metric argument (retained=${retained})`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const input = retained ? { filesystem: (fixtureFs1), cwd: "/" } : new Map<string, Uint8Array>();
        const result = await runMagickCli(["xc:red", "xc:lime", "-metric", "info:"], input);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("missing an argument for option '-metric'");
        expect(result.stdout).toBe("");
    });
}
