import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

const pixel = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
const gravity = "None\nCenter\nEast\nForget\nNorthEast\nNorth\nNorthWest\nSouthEast\nSouth\nSouthWest\nWest\n";

it.each([
    { args: ["-comment", "-list"], property: "comment" },
    { args: ["-label", "-list"], property: "label" },
    { args: ["-caption", "-list"], property: "caption" },
    { args: ["-set", "comment", "-list"], property: "comment" },
    { args: ["-set", "-list", "literal"], property: "-list", value: "literal" }
])("preserves mogrify metadata operands: $args", ({ args, property, value }) => {
    const files = new Map([["/in.ppm", pixel]]);
    expect(runMagickCliSync(["mogrify", "-format", "png", ...args, "/in.ppm"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(runMagickCliSync(["identify", "-format", `%[${property}]`, "/in.png"], files)).toEqual({ exitCode: 0, stdout: value ?? "-list", stderr: "" });
});

it("preserves metadata in retained mogrify", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.ppm", pixel);
    expect(await runMagickCli(["mogrify", "-format", "png", "-set", "comment", "-list", "/in.ppm"], { filesystem, cwd: "/" })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const files = new Map([["/in.png", await readFuseFile(filesystem, "/in.png")]]);
    expect(runMagickCliSync(["identify", "-format", "%c", "/in.png"], files).stdout).toBe("-list");
});

it("keeps compare property values out of the list query", () => {
    const files = new Map([["/in.ppm", pixel]]);
    const result = runMagickCliSync(["compare", "-set", "comment", "-list", "/in.ppm", "/in.ppm", "/diff.png"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(runMagickCliSync(["identify", "-format", "%c", "/diff.png"], files).stdout).toBe("-list");
});

it("keeps identify definition values out of the list query", () => {
    expect(runMagickCliSync(["identify", "-define", "-list", "-format", "%w", "/in.ppm"], new Map([["/in.ppm", pixel]]))).toEqual({ exitCode: 0, stdout: "1", stderr: "" });
});

// ImageMagick 7.1.2-31 consumes one metadata operand, or two for -set,
// even when the operand begins with a dash; only absent operands are missing.
it.each([["-comment"], ["-label"], ["-caption"], ["-set"], ["-set", "comment"], ["-set", "-list"]])("reports missing mogrify metadata arguments: %j", (...args) => {
    expect(runMagickCliSync(["mogrify", ...args], new Map())).toEqual({ exitCode: 1, stdout: "", stderr: `mogrify: missing argument '${args[0]}'\n` });
});

it.each([[], ["-comment", "-list"], ["-label", "-list"], ["-set", "comment", "-list"], ["-comment", "--"], ["-set", "comment", "--"]])("recognizes a query after metadata operands: %j", (...args) => {
    expect(runMagickCliSync(["mogrify", ...args, "-list", "Gravity"], new Map())).toEqual({ exitCode: 0, stdout: gravity, stderr: "" });
});

it("does not query a filename after the option terminator", () => {
    const result = runMagickCliSync(["--", "-list", "null:"], new Map([["-list", pixel]]));
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

it("leaves incomplete compare metadata to its argument validator", () => {
    expect(runMagickCliSync(["compare", "-set", "-list"], new Map())).toEqual({ exitCode: 2, stdout: "", stderr: "compare: missing an argument for option '-set'\n" });
});
