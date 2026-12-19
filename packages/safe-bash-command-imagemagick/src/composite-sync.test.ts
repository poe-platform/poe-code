import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-38 Q16-HDRI output for the full 3x2 RGB/RGBA images.
const cases = [
    { alpha: false, compose: "Multiply", synchronized: "4e104eff0d4703ff8d1c10ff00a045ff500032ff2f2a47ff", independent: "4e104eff0d4703ff8d1c10ff00a045ff500032ff2f2a47ff" },
    { alpha: false, compose: "Difference", synchronized: "643c82ff286e14ff140a3cff3c5f8cffaf321cff8c1e50ff", independent: "643c82ff286e14ff140a3cff3c5f8cffaf321cff8c1e50ff" },
    { alpha: true, compose: "Multiply", synchronized: "4e104eff2d6115e0b8482fa005e258d0a70059ff7b4255ff", independent: "4e104eff0d4703608d1c102000a04530500032802f2a4780" },
    { alpha: true, compose: "Difference", synchronized: "643c820039721d40a044384012d36980d7194e7faa3c5a7f", independent: "643c8200286e1440140a3c403c5f8c80af321c7f8c1e507f" },
];

for (const retained of [false, true])
for (const sync of [undefined, "true", "false"])
it.each(cases)(`retained=${retained}, compose:sync=${sync}: $compose, alpha=$alpha`, async ({ alpha, compose, synchronized, independent }) => {
    const files = new Map<string, Uint8Array>();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const destination = Buffer.from(alpha ? "c828dcff28c81480b45a644000ff50c0ff0080ff3c78b480" : "c828dc28c814b45a6400ff50ff00803c78b4", "hex");
    const source = Buffer.from(alpha ? "64645aff505a28c0c85028803ca0dc4050326480c85a64ff" : "64645a505a28c850283ca0dc503264c85a64", "hex");
    for (const [name, pixels] of [["dst", destination], ["src", source]] as const) {
        const bytes = Buffer.concat([Buffer.from(`P7\nWIDTH 3\nHEIGHT 2\nDEPTH ${alpha ? 4 : 3}\nMAXVAL 255\nTUPLTYPE ${alpha ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`), pixels]);
        files.set(`/${name}.pam`, bytes);
        if (retained) await writeFuseFile(fs, `/${name}.pam`, bytes);
    }
    const args = ["/dst.pam", "/src.pam", ...(sync === undefined ? [] : ["-define", `compose:sync=${sync}`]),
        "-compose", compose, "-composite", "-depth", "8", "rgba:/out.raw"];
    expect(retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(sync === "false" ? independent : synchronized);
    if (sync === "false" && alpha) {
        expect([...bytes]).toEqual([...destination].map((value, i) => compose === "Multiply"
            ? Math.round(value * source[i]! / 255) : Math.abs(value - source[i]!)));
    }
});

for (const retained of [false, true])
it.each([
    { name: "layer compositor", settings: ["-define", "compose:sync=false"], layers: true, expected: "0d470360" },
    { name: "selected channel", settings: ["-define", "compose:sync=false", "-channel", "R"], expected: "0dc81480" },
    { name: "reset definition", settings: ["-define", "compose:sync=false", "+define", "compose:sync"], expected: "2d6115e0" },
    { name: "option setting", settings: ["-set", "option:compose:sync", "false"], expected: "0d470360" },
])(`retained=${retained}: $name`, async ({ settings, layers, expected }) => {
    const files = new Map<string, Uint8Array>();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["xc:#28c81480", ...(layers ? ["null:"] : []), "xc:#505a28c0", ...settings, "-compose", "Multiply",
        ...(layers ? ["-layers", "Composite"] : ["-composite"]), "-depth", "8", "rgba:/out.raw"];
    expect(retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
