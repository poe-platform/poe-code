import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import zip from "./miff-zip-fixtures.json" with { type: "json" };
import bzip from "./miff-bzip-input-fixtures.json" with { type: "json" };
import lzma from "./miff-lzma-fixtures.json" with { type: "json" };
import cmyk from "./miff-cmyk-fixtures.json" with { type: "json" };
import metaFixtures from "../../../tests/fixtures/media/miff-meta-fixtures.json" with { type: "json" };

const profiled = readFileSync(new URL("./fixtures/image-ast/miff/exif-xmp.miff", import.meta.url));
const frames = [
    ...zip.map(item => Buffer.from(item.bytes, "base64")),
    ...bzip.filter(item => item.compression === "BZip").map(item => Buffer.from(item.bytes, "base64")),
    Buffer.from(lzma.LZMA8, "base64"), Buffer.from(lzma.LZMA16, "base64"),
    ...cmyk.map(item => Buffer.from(item.miff, "base64")),
    ...metaFixtures.map(item => Buffer.from(item.input, "hex")),
    profiled, Buffer.from(profiled.toString("latin1").replace("exif:Artist=me", "exif:Artist=us").replace("me\0", "us\0"), "latin1")
];

it("identifies mixed native compressed, deep, CMYK, meta-channel and profiled frames completely", async () => {
    const fs = createMemoryFuseFileSystem(), bytes = Buffer.concat(frames);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.miff", bytes);
    for (const selector of ["", `[${frames.length - 1},0,${frames.length - 2},0]`, `[${frames.length - 1}-0]`]) {
        const args = ["-ping", "-format", "%s %w %h %n %z %[channels] %[colorspace] %[profiles] %[exif:Artist] %T;", "/in.miff" + selector];
        const expected = runIdentifyCliSync(args, new Map([["/in.miff", bytes]]));
        expect(expected.exitCode, expected.stderr).toBe(0);
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    }
    expect(await readFuseFile(fs, "/in.miff")).toEqual(new Uint8Array(bytes));
});

it.each(["truncated", "unsupported"])("rejects a later %s MIFF frame and releases its input", async fault => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const tail = Buffer.from(zip.find(item => item.compression === "Zip")!.bytes, "base64");
    const broken = fault === "truncated" ? tail.subarray(0, tail.length - 2) : Buffer.from(tail.toString("latin1").replace("compression=Zip", "compression=JPEG"), "latin1");
    const bytes = Buffer.concat([profiled, broken]);
    await writeFuseFile(fs, "/in.miff", bytes);
    const opened = vi.spyOn(fs, "open"), released = vi.spyOn(fs, "release");
    for (const selector of ["", "[0]", "[1,0]"]) {
        const result = await runIdentifyCli(["-ping", "/in.miff" + selector], { filesystem: fs, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(fault === "truncated" ? "MIFF" : "Unsupported MIFF encoding");
    }
    expect(opened).toHaveBeenCalledTimes(3);
    expect(released).toHaveBeenCalledTimes(3);
    expect(await readFuseFile(fs, "/in.miff")).toEqual(new Uint8Array(bytes));
});
