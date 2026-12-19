import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli, runSipsCliSync } from "./index.js";

for (const route of ["map", "sync", "filesystem"] as const) {
  it.each([45, 90])(`preserves PNG16 rotation through ${route} at %i degrees`, async angle => {
    const color = [28114, 44562, 61524, 65535];
    const data16 = Uint16Array.from({ length: 40 * 30 * 4 }, (_, index) => color[index % 4]!);
    const input = encodeImage({ width: 40, height: 30, format: "png", depth: "ushort", channels: 3,
      hasAlpha: false, space: "rgb16", density: 72, data16,
      data: Uint8Array.from(data16, value => Math.round(value / 257)) }, {}).data;
    const args = ["-r", String(angle), "--padColor", "000000", "/in.png", "--out", "/out.png"];
    let bytes: Uint8Array;
    if (route === "filesystem") {
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/in.png", input);
      expect(await runSipsCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
      bytes = await readFuseFile(filesystem, "/out.png");
      expect(await readFuseFile(filesystem, "/in.png")).toEqual(input);
    } else {
      const files = new Map([["/in.png", input]]);
      const result = route === "sync" ? runSipsCliSync(args, files) : await runSipsCli(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      bytes = files.get("/out.png")!;
      expect(files.get("/in.png")).toEqual(input);
    }
    expect(bytes[24]).toBe(16);
    const output = decodeImage(bytes);
    expect(output).toMatchObject({ width: angle === 45 ? 49 : 30, height: angle === 45 ? 49 : 40, depth: "ushort", channels: 3 });
    expect(Array.from(output.data16!.slice(0, 4))).toEqual(angle === 45 ? [0, 0, 0, 65535] : color);
    const center = (Math.floor(output.height / 2) * output.width + Math.floor(output.width / 2)) * 4;
    expect(Array.from(output.data16!.slice(center, center + 4))).toEqual(color);
  });
}
