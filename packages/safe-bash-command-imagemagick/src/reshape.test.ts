import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import sharp from "@poe-code/image-ast";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli } from "./index.js";

const pixels = Uint8Array.from([
    10, 20, 30, 255, 60, 70, 80, 128, 100, 110, 120, 0,
    150, 160, 170, 64, 200, 210, 220, 255, 250, 240, 230, 192
]);

for (const retained of [false, true]) {
    describe(`reshape (${retained ? "retained" : "buffered"})`, () => {
        async function fixture() {
            const input = await sharp(pixels, { raw: { width: 3, height: 2, channels: 4 } }).png().toBuffer();
            const files = new Map([["/input.png", input], ["/output.rgba", new Uint8Array([42])]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            return { files, filesystem, source: retained ? { filesystem, cwd: "/" } : files };
        }

        it.each(["2x3", "2x3!"])("preserves every RGBA byte with %s", async geometry => {
            const { files, filesystem, source } = await fixture();
            const result = await runConvertCli(["/input.png", "-reshape", geometry, "-depth", "8", "-write", "rgba:/output.rgba", "-format", "%wx%h", "info:"], source);
            expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "2x3" });
            expect(retained ? await readFuseFile(filesystem, "/output.rgba") : files.get("/output.rgba")).toEqual(pixels);
        });

        it("reshapes each image in a list using expanded geometry", async () => {
            const { source } = await fixture();
            const result = await runConvertCli(["/input.png", "/input.png", "-reshape", "%[fx:h]x%[fx:w]", "-format", "%wx%h;", "info:"], source);
            expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "2x3;2x3;" });
        });

        it("honors dimension limits before replacing output", async () => {
            const { files, filesystem, source } = await fixture();
            const result = await runConvertCli(["-limit", "width", "3", "/input.png", "-reshape", "6x1", "rgba:/output.rgba"], source);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain("width");
            expect(retained ? await readFuseFile(filesystem, "/output.rgba") : files.get("/output.rgba")).toEqual(new Uint8Array([42]));
        });

        it("retains non-byte-aligned 16-bit samples", async () => {
            const { files, filesystem, source } = await fixture();
            const bytes = Uint8Array.from({ length: 48 }, (_, i) => i * 29 % 256);
            files.set("/input.rgba", bytes);
            await writeFuseFile(filesystem, "/input.rgba", bytes);
            const result = await runConvertCli(["-size", "3x2", "-depth", "16", "-endian", "MSB", "rgba:/input.rgba", "-reshape", "2x3!", "rgba:/output.rgba"], source);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(retained ? await readFuseFile(filesystem, "/output.rgba") : files.get("/output.rgba")).toEqual(bytes);
        });

        it.each(["2x2", "0x6", "-2x-3", "2xno", "2x3junk", "2x3x1", "", "NaNx3", "Infinityx1", "9007199254740992x1"])("rejects %s before replacing output", async geometry => {
            const { files, filesystem, source } = await fixture();
            const result = await runConvertCli(["/input.png", "-reshape", geometry, "rgba:/output.rgba"], source);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain(geometry === "2x2" ? "image pixel count does not match '-reshape' dimensions" : "invalid argument for option '-reshape'");
            expect(retained ? await readFuseFile(filesystem, "/output.rgba") : files.get("/output.rgba")).toEqual(new Uint8Array([42]));
        });
    });
}
