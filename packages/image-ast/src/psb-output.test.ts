import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";


it("supports explicit PSB output and infers PSB file destinations", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const input = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
    const explicit = sharp(input).toFormat("psb").toBufferSync();
    expect(Buffer.from(explicit.subarray(0, 8)).toString("hex")).toBe("3842505300020000");
    await writeFuseFile(filesystem, "/input.ppm", input);
    const info = await sharp("/input.ppm", { filesystem: filesystem }).toFile("/out.psb");
    expect(info.format).toBe("psb");
    expect(await readFuseFile(filesystem, "/out.psb")).toEqual(explicit);
});
