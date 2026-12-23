import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";

import * as raster from "./image-raster.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

it("describes supported settings and operators without decoding images or accessing files", async () => {
    const decode = vi.spyOn(raster, "decodeMagickImage");
    const fs = createMemoryFuseFileSystem();
    const open = vi.spyOn(fs, "open");
    const create = vi.spyOn(fs, "create");
    const lookup = vi.spyOn(fs, "lookup");
    onTestFinished(() => { vi.restoreAllMocks(); fs.destroy(); });
    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(["-help"], files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Image Settings:\n");
    expect(result.stdout).toContain("Image Operators:\n");
    for (const section of ["Image Channel Operators:", "Image Sequence Operators:", "Image Stack Operators:", "Miscellaneous Options:"]) {
        expect(result.stdout).toContain(section);
    }
    expect(result.stdout).toMatch(/-resize geometry\s+resize the image/);
    expect(result.stdout).toMatch(/-crop geometry\s+cut out a rectangular region/);
    expect(result.stdout).toMatch(/-rotate degrees\s+rotate the image/);
    expect(result.stdout).toMatch(/-background color\s+background color/);
    expect(result.stdout).toContain("-list type");
    expect(result.stdout).not.toMatch(/-display|-distribute-cache|Delegates:|Compiler:|x86_64/);
    expect(result.stdout.length).toBeLessThan(12000);
    expect(result.stdout.endsWith("\n")).toBe(true);
    for (const argv of [[], ["-help"], ["--help"], ["-h"]]) {
        expect(runMagickCliSync(argv, files)).toEqual(result);
        expect(await runMagickCli(argv, files)).toEqual(result);
        expect(await runMagickCli(argv, { filesystem: fs, cwd: "/" })).toEqual(result);
        expect(await runMagickCli(argv, {
            get filesystem(): never { throw new Error("unexpected filesystem access"); },
            get stdin(): never { throw new Error("unexpected stdin access"); },
            cwd: "/",
        })).toEqual(result);
    }
    expect(decode).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("retains unknown-option errors", async () => {
    const argv = ["-not-a-magick-option", "null:"];
    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(11);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("unrecognized option '-not-a-magick-option'");
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(await runMagickCli(argv, { filesystem: fs, cwd: "/" })).toEqual(result);
});

it.each([false, true])("honors the command output budget (fits: %s)", async (fits) => {
    const expected = runMagickCliSync(["-help"], new Map()).stdout;
    const maxBytes = new TextEncoder().encode(expected).length - (fits ? 0 : 1);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-help"]);
    const refusal = new Error("output byte limit exceeded");
    let stdout = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (stdout.length + bytes.length > maxBytes) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() { throw new Error("unexpected stderr"); } },
    });
    if (fits) {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(expected);
    } else {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
