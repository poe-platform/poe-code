import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runConvertCli, runConvertCliSync, runMontageCli } from "./index.js";

for (const mode of ["sync", "buffered", "retained", "montage", "montage-retained"] as const) {
  it.each(["90x90", "45x45", "180x180", "0x0", "30x0", "0x30", "-90x-90", "90"])(`${mode}: transforms annotation %s about its baseline`, async angles => {
    const render = async (geometry: string) => {
      const args = ["-size", "240x240", "xc:white", "-fill", "black", "-pointsize", "24", "-annotate", `${geometry}+120+120`, "Hello"];
      const montage = mode.startsWith("montage");
      if (montage) args.push("-geometry", "+0+0", "-tile", "1x1");
      args.push("out.png");
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const files = new Map<string, Uint8Array>();
      const retained = mode.endsWith("retained");
      const input = retained ? { filesystem: fs, cwd: "/" } : files;
      const result = mode === "sync" ? runConvertCliSync(args, files)
        : await (montage ? runMontageCli : runConvertCli)(args, input);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
      const points: number[][] = [];
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        if (image.data[(y * image.width + x) * 4]! < 128) points.push([x, y]);
      }
      expect(points.length).toBeGreaterThan(0);
      return points;
    };
    const baseline = await render("0x0"), actual = await render(angles);
    const [first, second = first] = angles.split("x").map(Number);
    const a = first! * Math.PI / 180, b = second! * Math.PI / 180;
    const expected = baseline.map(([x, y]) => [
      120 + Math.cos(a) * (x! + 0.5 - 120) - Math.sin(b) * (y! + 0.5 - 120) - 0.5,
      120 + Math.sin(a) * (x! + 0.5 - 120) + Math.cos(b) * (y! + 0.5 - 120) - 0.5
    ]);
    for (const axis of [0, 1]) {
      expect(Math.abs(Math.min(...actual.map(p => p[axis]!)) - Math.min(...expected.map(p => p[axis]!)))).toBeLessThanOrEqual(1);
      expect(Math.abs(Math.max(...actual.map(p => p[axis]!)) - Math.max(...expected.map(p => p[axis]!)))).toBeLessThanOrEqual(1);
    }
  });
}
