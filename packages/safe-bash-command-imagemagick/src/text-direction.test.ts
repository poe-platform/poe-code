import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";
import { fontTextLines } from "./font/direction.js";
import cases from "./text-direction-cases.json" with { type: "json" };

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));
// Recorded with the bundled FreeType renderer and checked-in DejaVu Sans before
// bidi support, using the independently specified visual strings in the fixture.
// These verify Unicode run placement, not native ImageMagick shaping parity.
it.each(cases)("$direction $route mixed Latin, Hebrew and digits", ({ direction, route, hash }) => {
    const text = "ABC אבג 123";
    const operation = route === "annotate" ? ["xc:white", "-annotate", "+4+24", text]
        : route === "draw" ? ["xc:white", "-draw", `text 4,24 '${text}'`] : [`${route}:${text}`];
    const files = new Map([["/font.ttf", font]]);
    const result = runMagickCliSync(["-font", "/font.ttf", "-pointsize", "20", "-size", "180x40",
        "-direction", direction, ...operation, "-depth", "8", "rgba:/out"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(hash);
});

it("retained SDK applies direction and preserves existing output on invalid direction", async () => {
    const fs = createMemoryFuseFileSystem();
    try {
        await writeFuseFile(fs, "/font.ttf", font);
        const args = ["-font", "/font.ttf", "-pointsize", "20", "-size", "180x40", "-direction", "right-to-left",
            "caption:ABC אבג 123", "-depth", "8", "rgba:/out"];
        const result = await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        const output = await readFuseFile(fs, "/out");
        expect(createHash("sha256").update(output).digest("hex")).toBe(cases[7]!.hash);
        const invalid = await runMagickCli(["xc:white", "-direction", "sideways", "rgba:/out"], { filesystem: fs, cwd: "/" });
        expect(invalid.exitCode).not.toBe(0);
        expect(invalid.stderr).toContain("invalid argument for -direction");
        expect(await readFuseFile(fs, "/out")).toEqual(output);
    } finally { await fs.destroy(); }
});

it("accepts direction without text and resets it", () => {
    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(["-size", "2x2", "xc:#0a141e", "-direction", "left-to-right", "-depth", "8", "rgba:/out"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(files.get("/out")).toEqual(new Uint8Array([10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255]));
    files.set("/font.ttf", font);
    const reset = runMagickCliSync(["-font", "/font.ttf", "-size", "180x40", "-pointsize", "20", "-direction", "right-to-left", "+direction", "label:ABC אבג 123", "-depth", "8", "rgba:/reset"], files);
    expect(reset.exitCode, reset.stderr).toBe(0);
    expect(createHash("sha256").update(files.get("/reset")!).digest("hex")).toBe(cases[2]!.hash);
});

it.each(["sideways", "", "rtl"])("rejects invalid direction %j before output", value => {
    const keep = new TextEncoder().encode("KEEP"), files = new Map([["/out", keep]]);
    const result = runMagickCliSync(["xc:white", "-direction", value, "rgba:/out"], files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("invalid argument for -direction");
    expect(files.get("/out")).toEqual(keep);
});


it.each([
    { text: "ABC אבג 123", direction: "left-to-right" as const, expected: ["ABC 123 גבא"] },
    { text: "ABC אבג 123", direction: "right-to-left" as const, expected: ["123 גבא ABC"] },
    { text: "אבג (ABC)", direction: "right-to-left" as const, expected: ["(ABC) גבא"] },
    { text: "אבג 😀 XYZ", direction: "right-to-left" as const, expected: ["XYZ 😀 גבא"] },
    { text: "ABC \u2067אבג 123\u2069 Z", direction: "left-to-right" as const, expected: ["ABC 123 גבא Z"] },
    { text: "אבג\nABC 123", direction: "right-to-left" as const, expected: ["גבא", "ABC 123"] }
])("orders text and punctuation without reversing digits or surrogate pairs: $text", ({ text, direction, expected }) => {
    expect(fontTextLines(text, direction)).toEqual(expected);
});

it("retains embedding context across soft caption breaks", () => {
    expect(fontTextLines("\u202eABC DEF\u202c", "left-to-right", ["\u202eABC", "DEF\u202c"]))
        .toEqual(["CBA", "FED"]);
});

it("rejects oversized text before producing a label and observes cancellation", () => {
    const keep = new Uint8Array([1, 2, 3]), files = new Map([["/out", keep]]);
    const result = runMagickCliSync(["-direction", "right-to-left", `label:${"a".repeat(65537)}`, "rgba:/out"], files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("font text exceeds layout limit");
    expect(files.get("/out")).toEqual(keep);
    const reason = new Error("cancel layout");
    expect(() => fontTextLines("ABC", "right-to-left", undefined, AbortSignal.abort(reason))).toThrow(reason);
});


it("handles many small paragraphs within the text bound", () => {
    expect(fontTextLines("א\n".repeat(4096), "right-to-left")).toEqual([...Array<string>(4096).fill("א"), ""]);
});
