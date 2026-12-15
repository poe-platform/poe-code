import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";

import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Independently encoded 3x2 RGBA frames with empty or 64-byte FRAM names.
// ImageMagick 7.1.2-35 and 7.1.2-37 both emit exactly "3 2\n" per frame.
for (const mode of ["sync", "buffered", "retained"] as const)
for (const count of [1, 10, 100])
for (const nameSize of [0, 64])
it.each([false, true])(`identifies all ${count} MNG frames (${mode}, name=${nameSize}, ping=%s)`, async ping => {
    const bytes = readFileSync(new URL(`./fixtures/identify-mng/mng-${count}-name${nameSize}.mng`, import.meta.url));
    const files = new Map([["/in.mng", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const args = [...(ping ? ["-ping"] : []), "-format", "%w %h\\n", "/in.mng"];
    const result = mode === "sync" ? runIdentifyCliSync(args, files)
        : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "3 2\n".repeat(count), stderr: "" });
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(count);
    if (mode === "retained") {
        expect(open).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
    }
});

it.each(["sync", "buffered", "retained"] as const)("preserves MNG selectors, list order and per-input formats (%s)", async mode => {
    const bytes = readFileSync(new URL("./fixtures/identify-mng/mng-10-name64.mng", import.meta.url));
    const files = new Map([["/in.mng", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", bytes);
    const args = ["-ping", "-format", "selected:%s/%p/%n;", "/in.mng[9,0,9]",
        "-format", "all:%s/%p/%n;", "MNG:/in.mng",
        "-format", "range:%s/%p/%n;", "/in.mng[2-0]"];
    const result = mode === "sync" ? runIdentifyCliSync(args, files)
        : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout:
        "selected:9/0/3;selected:0/1/3;selected:9/2/3;"
        + Array.from({ length: 10 }, (_, page) => `all:${page}/${page}/10;`).join("")
        + "range:2/0/3;range:1/1/3;range:0/2/3;" });
});

it.each(["read", "output"])("closes the retained MNG input when %s is cancelled", async phase => {
    const bytes = readFileSync(new URL("./fixtures/identify-mng/mng-100-name64.mng", import.meta.url));
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel MNG");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", bytes);
    const read = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const result = await read(...args);
        if (args[2] >= 4096n) controller.abort(reason);
        return result;
    });
    await expect(runIdentifyCli(["-ping", "/in.mng"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});
