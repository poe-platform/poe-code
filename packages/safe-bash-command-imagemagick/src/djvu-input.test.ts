import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli } from "./index.js";

// JPEG and exact RGBA recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAICAgMAAAAAAAAAAAAAAAEDAgQABRESIf/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHxEBAQABAwUBAAAAAAAAAAAAAQIDBAYRAAUHEiEV/9oADAMBAAIRAxEAPwA/29Cona3EqT1guwyERyfAJEDC2n8obs7DH5mg1jOHEsyM47SReD2uapA+ArwAHAB1fts+MNp737FoNyd80Zk1eqwYcuWyrxl5LxRV36Y6iBqlqvWTlVfq9f/Z", "base64");
const rgba = Buffer.from("e82b25ff126ae6ff1f67ddffef410effe92c0eff2362edff0fc578ffea3723ffdd3721ff", "hex");
function chunk(id: string, payload: Uint8Array): Buffer {
    const bytes = Buffer.alloc(8 + payload.length + payload.length % 2);
    bytes.write(id); bytes.writeUInt32BE(payload.length, 4); bytes.set(payload, 8);
    return bytes;
}
function djvu(...chunks: Uint8Array[]): Buffer {
    return Buffer.concat([Buffer.from("AT&T"), chunk("FORM", Buffer.concat([Buffer.from("DJVU"), ...chunks]))]);
}
const info = chunk("INFO", Buffer.from("000300031a0048001601", "hex"));
const background = chunk("BGjp", jpeg);

for (const retained of [false, true]) {
    it(`reads inferred and explicit local DJVU pages and the JPEG control (retained=${retained})`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        const bytes = djvu(info, background);
        const files = new Map([["/tiny.djvu", bytes], ["/input.bin", bytes], ["/plain.jpg", jpeg]]);
        for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
        const access = retained ? { filesystem, cwd: "/" } : files;
        for (const input of ["/tiny.djvu", "DJVU:/tiny.djvu", "djvu:/input.bin", "/input.bin", "/plain.jpg"]) {
            const format = input === "/plain.jpg" ? "JPEG" : "DJVU";
            const args = [input, "-depth", "8", "-write", "RGBA:/out.raw", "-format", "%m:%w,%h;", "info:/out.meta"];
            const result = retained ? await runConvertCli(args, access) : runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const pixels = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
            expect(Buffer.from(pixels)).toEqual(rgba);
            expect(new TextDecoder().decode(metadata)).toBe(`${format}:3,3;`);
            expect(await runIdentifyCli(["-format", "%m:%w,%h;", input], access)).toMatchObject({ exitCode: 0, stdout: `${format}:3,3;`, stderr: "" });
        }
        expect(Buffer.from(retained ? await readFuseFile(filesystem, "/tiny.djvu") : files.get("/tiny.djvu")!)).toEqual(bytes);
    });
    it(`preserves the destination for invalid DJVU input and exhausted limits (retained=${retained})`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        for (const limits of [[], ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
            const bytes = limits.length ? djvu(info, background) : djvu(info, background).subarray(0, -1);
            const files = new Map<string, Uint8Array>([["/tiny.djvu", bytes], ["/out.raw", Uint8Array.of(42)]]);
            for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
            const result = await runConvertCli([...limits, "DJVU:/tiny.djvu", "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            if (limits.length) expect(result.stderr).toContain("limit");
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(Uint8Array.of(42));
        }
    });
}
