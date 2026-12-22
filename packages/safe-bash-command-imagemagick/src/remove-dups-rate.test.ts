import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-37 recordings: truncate each frame to milliseconds,
// then normalize each merged pair to centiseconds before the next merge.
const samples = Object.values(JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/removedups-rate.json.gz", import.meta.url))).toString())) as {
    case: { name: string; args: string[] };
    expected: { meta: string; raw: string; warning: boolean } | number[];
}[];

for (const retained of [false, true]) {
    it.each(samples)(`matches recorded RemoveDups timing: $case.name (retained=${retained})`, async sample => {
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const result = retained
            ? await runMagickCli(sample.case.args, { filesystem: fs, cwd: "/" })
            : await runConvertCli(sample.case.args, files);

        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const raw = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        if (Array.isArray(sample.expected)) {
            expect(decodeImage(raw, { animated: true }).delay).toEqual(sample.expected.map(ticks => ticks * 10));
        } else {
            const meta = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
            expect(new TextDecoder().decode(meta)).toBe(sample.expected.meta);
            expect(Buffer.from(raw).toString("hex")).toBe(sample.expected.raw);
        }
    });

    it.each([
        { rates: ["3x100", "4x20"], ticks: 23 },
        { rates: ["0x20", "4x20"], ticks: 20 },
        { rates: ["4x20", "0x100"], ticks: 20 },
        { rates: ["0x20", "0x100"], ticks: 0 },
        { rates: ["1x200", "1x200", "1x200"], ticks: 1 },
    ])(`retains later disposal and zero delays: $rates (retained=${retained})`, async ({ rates, ticks }) => {
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const args = ["-size", "3x2", ...rates.flatMap((rate, i) => [
            "-dispose", i === rates.length - 1 ? "Background" : "Previous", "-delay", rate, "xc:red",
        ]), "-dispose", "None", "-delay", "10x100", "xc:blue", "-layers", "RemoveDups",
        "-write", "GIF:/out.gif", "-format", "%T:%D;", "info:"];
        const result = retained
            ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
            : await runConvertCli(args, files);

        expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: `${ticks}:Background;10:None;` });
        const gif = retained ? await readFuseFile(fs, "/out.gif") : files.get("/out.gif")!;
        expect(decodeImage(gif, { animated: true }).delay).toEqual([ticks * 10, 100]);
        expect(decodeImage(gif, { page: 0, coalesce: false }).disposal).toBe(2);
    });
}
