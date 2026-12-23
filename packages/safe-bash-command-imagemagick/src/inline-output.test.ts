import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";
import fixture from "./fixtures/inline-output.json" with { type: "json" };

// ImageMagick 7.1.2-35: INLINE keeps the input encoding, emits no newline,
// and writes a PNG or PAM data URI to the filename after the coder prefix.
const pam = Uint8Array.from(Buffer.from(fixture["/a8.pam"], "hex"));
for (const retained of [false, true]) {
    for (const [path, mime] of [["/a.png", "image/png"], ["/a8.pam", "image/x-portable-anymap"]] as const) {
        it(`writes ${mime} INLINE output with intact pixels, retained=${retained}`, async () => {
            const input = Uint8Array.from(Buffer.from(fixture[path], "hex"));
            const files = new Map<string, Uint8Array>([[path, input]]), filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, path, input);
            const result = await runConvertCli([path, "INLINE:/out.txt"], retained ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
            const output = retained ? await readFuseFile(filesystem, "/out.txt") : files.get("/out.txt")!;
            const text = new TextDecoder().decode(output), prefix = `data:${mime};base64,`;
            expect(text.startsWith(prefix)).toBe(true);
            const payload = Uint8Array.from(Buffer.from(text.slice(prefix.length), "base64"));
            expect(text).toBe(prefix + Buffer.from(payload).toString("base64"));
            expect(decodeImage(payload)).toMatchObject({ width: 3, height: 3, data: decodeImage(pam).data });
            if (path.endsWith(".pam")) expect(payload).toEqual(pam);
            const names = retained ? (await readFuseDirectory(filesystem, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(names.sort()).toEqual([path, "/out.txt"].sort());
        });
    }
    it(`supports INLINE stdout and -write, retained=${retained}`, async () => {
        const files = new Map([["/a.pam", pam]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/a.pam", pam);
        const result = await runConvertCli(["/a.pam", "-write", "inline:/copy.txt", "inline:-"], retained ? { filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "", stdoutBytes: new TextEncoder().encode("data:image/x-portable-anymap;base64," + Buffer.from(pam).toString("base64")) });
        expect(retained ? await readFuseFile(filesystem, "/copy.txt") : files.get("/copy.txt")).toEqual(result.stdoutBytes);
    });
}
it("supports INLINE through the synchronous SDK", () => {
    expect(runConvertCliSync(["/a.pam", "INLINE:-"], new Map([["/a.pam", pam]]))).toMatchObject({
        exitCode: 0, stderr: "", stdoutBytes: new TextEncoder().encode("data:image/x-portable-anymap;base64," + Buffer.from(pam).toString("base64"))
    });
});
for (const extra of [-1, 0]) {
    it(`counts the data URI header and base64 expansion against the file output budget (${extra})`, async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const original = Uint8Array.of(42);
        await writeFuseFile(filesystem, "/a.pam", pam);
        await writeFuseFile(filesystem, "/out.txt", original);
        const expected = new TextEncoder().encode("data:image/x-portable-anymap;base64," + Buffer.from(pam).toString("base64"));
        const registerCleanup = () => {};
        let written = 0;
        bindFileOutputBudget({ registerCleanup }, sink => ({ async write(bytes) {
            if (written + bytes.length > expected.length + extra) throw new Error("output byte limit exceeded");
            await sink.write(bytes); written += bytes.length;
        } }));
        const result = await runConvertCli(["/a.pam", "INLINE:/out.txt"], { filesystem, cwd: "/", registerCleanup });
        expect(result.exitCode).toBe(extra ? 1 : 0);
        if (extra) expect(result.stderr).toContain("output byte limit exceeded");
        expect(await readFuseFile(filesystem, "/out.txt")).toEqual(extra ? original : expected);
    });
}

for (const width of [4097, 4098, 4099]) {
    it(`streams bounded base64 across image chunks with width ${width}`, async () => {
        const header = new TextEncoder().encode(`P7\nWIDTH ${width}\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`);
        const input = new Uint8Array(header.length + width * 4);
        input.set(header);
        for (let i = header.length; i < input.length; i++) input[i] = i % 256;
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/wide.pam", input);
        const chunks: Uint8Array[] = [];
        const result = await runConvertCli(["/wide.pam", "INLINE:-"], {
            filesystem, cwd: "/", stdout: { async write(bytes) { expect(bytes.length).toBeLessThanOrEqual(16384); chunks.push(bytes); } }
        });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const expected = "data:image/x-portable-anymap;base64," + Buffer.from(input).toString("base64");
        expect(Buffer.concat(chunks).toString()).toBe(expected);
        expect(runConvertCliSync(["/wide.pam", "INLINE:-"], new Map([["/wide.pam", input]])))
            .toMatchObject({ exitCode: 0, stdoutBytes: new TextEncoder().encode(expected) });
    });
}
