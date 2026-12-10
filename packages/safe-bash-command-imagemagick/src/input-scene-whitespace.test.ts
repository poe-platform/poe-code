import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Native ImageMagick: four 4x3 red/lime/blue/yellow frames, delays 7/11/17/23.
const fixture = Uint8Array.from(Buffer.from("R0lGODlhBAADAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAABAADAAACA4SPVgAh+QQACwAAACwAAAAABAADAIAA/wAAAAACA4SPVgAh+QQAEQAAACwAAAAABAADAIAAAP8AAAACA4SPVgAh+QQAFwAAACwAAAAABAADAID//wAAAAACA4SPVgA7", "base64"));

for (const mode of ["buffered", "retained", "command", "sync"] as const) {
    for (const [spec, pages] of [
        ["1,3", [1, 3]], ["1, 3", [1, 3]], [" 1 ", [1]],
        [" 1 , 3 ", [1, 3]], ["1 - 3", [1, 2, 3]], ["1 3", []],
        ["3,0-1", [3, 0, 1]], ["2-3,0-1", [2, 3, 0, 1]],
        ["3-2,0", [3, 2, 0]], ["1,1-2", [1, 1, 2]],
        ["-1,0-1", [3, 0, 1]], ["0,-2--1", [0, 2, 3]],
        [" 3 , 0 - 1 ", [3, 0, 1, 0]], ["0-1,4", []],
        ["1-2", [1, 2]], ["1-2 ", [1, 2, 0]], ["1-2  ", [1, 2, 0]],
        [" 3 , 1 - 2", [3, 1, 2]], [" 3 , 1 - 2 ", [3, 1, 2, 0]],
        ["3,1 ", [3, 1]], ["3,1-2,", [3, 1, 2, 0]],
        ["-2--1 ", [2, 3, 0]], ["2-1 ", [2, 1, 0]],
        ["1-2 ,3", [1, 2, 3]], ["1-2 ,", [1, 2, 0]],
        ["1-2,3 ", [1, 2, 3]], ["-1 ", [3]],
        ["1-2\t", []], ["1-2\n", []], ["1-2\r", []], ["1-2z", []],
        ["1-2,3\t", []], ["2-1\r", []], ["1--1\t", []],
        ["-2--1\t", [0, 1, 2, 3]], ["-2--1\n", [0, 1, 2, 3]],
        ["-2--1\r", [0, 1, 2, 3]], ["-2-1\t", [0, 1, 2, 3]],
        ["3,-2--1\t", [0, 1, 2, 3]], ["3,1-2\t", [0, 1, 2, 3]]
    ] as const) {
        it(`${mode}: input scenes [${spec}] preserve frame pixels, dimensions, delays and invalid destinations`, async () => {
            const files = new Map([["in.gif", fixture], ["out.gif", fixture]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.gif", fixture);
            await writeFuseFile(filesystem, "/out.gif", fixture);
            const args = [`in.gif[${spec}]`, "out.gif"];
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write() {} }
            }) : mode === "sync" ? runConvertCliSync(args, files)
                : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
            const actual = mode === "buffered" || mode === "sync" ? files.get("out.gif")! : await readFuseFile(filesystem, "/out.gif");
            expect(result.exitCode).toBe(pages.length ? 0 : 1);
            if (!pages.length) {
                expect(actual).toEqual(fixture);
                return;
            }
            const decoded = decodeImage(actual, { animated: true });
            expect(decoded.pages ?? 1).toBe(pages.length);
            for (const [index, page] of pages.entries()) {
                const frame = decodeImage(actual, { page: index });
                const original = decodeImage(fixture, { page });
                expect([frame.width, frame.height]).toEqual([4, 3]);
                expect(frame.data).toEqual(original.data);
            }
            expect(decoded.delay).toEqual(pages.map(page => [70, 110, 170, 230][page]));
        });
    }
}

for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each(["1-2\t", "1-2\n", "1-2\r", "1-2z", "1-2,3\t", "2-1\r", "1--1\t"])(`${mode}: identify rejects malformed range [%s]`, async spec => {
        const files = new Map([["in.gif", fixture]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.gif", fixture);
        const args = ["-format", "%s:%wx%h:%T;", `in.gif[${spec}]`];
        const result = mode === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(files.get("in.gif")).toEqual(fixture);
        expect(await readFuseFile(filesystem, "/in.gif")).toEqual(fixture);
    });
    it.each(["-2--1\t", "-2--1\n", "-2--1\r", "-2-1\t", "3,-2--1\t", "3,1-2\t"])(`${mode}: identify preserves all frames for read geometry [%s]`, async spec => {
        const files = new Map([["in.gif", fixture]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.gif", fixture);
        const args = ["-format", "%s:%wx%h:%T:%D;", `in.gif[${spec}]`];
        const result = mode === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("0:4x3:7:Undefined;1:4x3:11:Undefined;2:4x3:17:Undefined;3:4x3:23:Undefined;");
        expect(files.get("in.gif")).toEqual(fixture);
        expect(await readFuseFile(filesystem, "/in.gif")).toEqual(fixture);
    });
    it(`${mode}: a single index followed by TAB remains valid read geometry`, async () => {
        const files = new Map([["in.gif", fixture]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.gif", fixture);
        const args = ["in.gif[1\t]", "out.gif"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        const actual = mode === "retained" ? await readFuseFile(filesystem, "/out.gif") : files.get("out.gif")!;
        expect(decodeImage(actual, { animated: true }).pages).toBe(4);
        for (const page of [0, 1, 2, 3]) {
            const frame = decodeImage(actual, { page, coalesce: false });
            expect([frame.width, frame.height]).toEqual([1, 1]);
            expect(frame.data).toEqual(decodeImage(fixture, { page }).data.slice(0, 4));
        }
    });
}
