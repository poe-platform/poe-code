import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
// Native ImageMagick 7, using the checked-in font; hashes cover actual glyph placement.
const cases = [
    {
        "options": [
            "-kerning",
            "5"
        ],
        "text": "label:Hello",
        "expected": "83x30",
        "hash": "67d259c2bd071792e7721542549c29fb8409ce6a68ab7b11b625fe31dd5bad32"
    },
    {
        "options": [
            "-kerning",
            "-2"
        ],
        "text": "label:Hello",
        "expected": "55x30",
        "hash": "8fa31ca74ad069ffa72ebefdd3231eae40f7d0ef896618888a451310a4cab530"
    },
    {
        "options": [
            "-interword-spacing",
            "30"
        ],
        "text": "label:a b",
        "expected": "61x30",
        "hash": "78016a3f628e5e504bc5f99247a5db8ec1a46d0201e91e298e5ec53c8bf2cb3d"
    },
    {
        "options": [
            "-interword-spacing",
            "-2"
        ],
        "text": "label:a b",
        "expected": "29x30",
        "hash": "645bff86e973efb963286ecbe6594d86bcd8a508369564f5dac181910e97907e"
    },
    {
        "options": [
            "-interline-spacing",
            "20"
        ],
        "text": "label:Hello\nHello",
        "expected": "63x79",
        "hash": "bda570ae6e41d0ba47c2714dba09320df8a5d0ee0f5123668863d986e2e7421f"
    },
    {
        "options": [
            "-size",
            "60x",
            "-interline-spacing",
            "20"
        ],
        "text": "caption:aa bb cc",
        "expected": "60x150",
        "hash": "337110669b4d756778b01a3dbedaaadf6e7aa912ee9e7d9f0f0ced9dd88310a7"
    },
    {
        "options": [
            "-size",
            "60x",
            "-kerning",
            "5"
        ],
        "text": "caption:aa bb cc",
        "expected": "60x90",
        "hash": "3735b01b02380fb11c4aac99c7e2719d025726f26558a373b61fdb158c453ea1"
    },
    {
        "options": [
            "-size",
            "60x",
            "-interword-spacing",
            "15"
        ],
        "text": "caption:aa bb cc",
        "expected": "60x90",
        "hash": "51837aec1ee402527b1cd304b09e2d30068836d83fc00ca588513935ca027073"
    },
    {
        "options": [
            "-kerning",
            "2.5",
            "-interword-spacing",
            "8",
            "-interline-spacing",
            "-3"
        ],
        "text": "label:a b\nc d",
        "expected": "44x56",
        "hash": "455127c4ebc172ea9569959d2b849c31c6639781c0d09119cdd594f6406c1ee9"
    }
];
for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each(cases)(`${mode}: $options $text`, async ({ options, text, expected, hash }) => {
        const files = new Map([["/font.ttf", font]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/font.ttf", font);
        const args = ["-font", "/font.ttf", "-pointsize", "24", ...options, text,
            "-depth", "8", "-write", "rgba:/pixels", "-format", "%wx%h", "info:/out"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        const pixels = mode === "retained" ? await readFuseFile(filesystem, "/pixels") : files.get("/pixels")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(hash);
    });
}

for (const mode of ["buffered", "retained", "sync"] as const) {
    for (const option of ["kerning", "interword-spacing", "interline-spacing"]) {
        it(`${mode}: applies and resets ${option} on annotations`, async () => {
            const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const render = async (settings: string[]) => {
                const args = ["-size", "120x100", "xc:white", "-pointsize", "12", ...settings,
                    "-annotate", "+10+20", "a b\nc d", "-depth", "8", "rgba:/out"];
                const result = mode === "sync" ? runMagickCliSync(args, files)
                    : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
                expect(result.exitCode, result.stderr).toBe(0);
                return mode === "retained" ? readFuseFile(filesystem, "/out") : files.get("/out")!;
            };
            const baseline = await render([]);
            expect(await render([`-${option}`, "10"])).not.toEqual(baseline);
            expect(await render([`-${option}`, "10", `+${option}`])).toEqual(baseline);
        });
        it.each([[], ["bad"], ["Infinity"]].map(values => ({ values })))(`${mode}: rejects invalid ${option} %j without overwriting output`, async ({ values }) => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/out", keep);
            const args = ["xc:white", `-${option}`, ...values, "/out"];
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            expect(result.exitCode).not.toBe(0);
            expect(mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")).toEqual(keep);
        });
    }
}

for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each([
    {
        "option": "kerning",
        "text": "Hello",
        "hash": "cbd62160ec4326c78c036fbdfcf6841d1a6a6be25babbe6fe887b8969609ea60"
    },
    {
        "option": "interword-spacing",
        "text": "a b",
        "hash": "582969be5e076a760f22db4a6d2a9ed76a56f86f74c7e6e7b43fe090d79eaff3"
    },
    {
        "option": "interline-spacing",
        "text": "a\nb",
        "hash": "74ac8c1f362ad4d48cedd9325681bdb2412468abcff0adaf6905dc20477c1bfd"
    }
])(`${mode}: native local-font annotation $option`, async ({ option, text, hash }) => {
        const files = new Map([["/font.ttf", font]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/font.ttf", font);
        const args = ["-size", "160x100", "xc:white", "-font", "/font.ttf", "-pointsize", "24", `-${option}`, "10",
            "-annotate", "+10+30", text, "-depth", "8", "rgba:/out"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const pixels = mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(hash);
    });
}
