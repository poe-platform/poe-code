import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { gravity: "sideways", top: undefined },
  { gravity: "", top: undefined },
  { gravity: "Centre", top: undefined },
  { gravity: "North-West", top: 0 },
  { gravity: "Undefined", top: 0 },
  { gravity: "None", top: 0 },
  { gravity: "Forget", top: 0 },
  { gravity: "NorthWest", top: 0 },
  { gravity: "North", top: 0 },
  { gravity: "NorthEast", top: 0 },
  { gravity: "West", top: 1 },
  { gravity: "Center", top: 1 },
  { gravity: "East", top: 1 },
  { gravity: "SouthWest", top: 2 },
  { gravity: "South", top: 2 },
  { gravity: "SouthEast", top: 2 },
  { gravity: "sOuThEaSt", top: 2 },
])(`sync: validates montage gravity $gravity before writing output`, async ({ gravity, top }) => {
  for (const output of top === undefined ? ["png:-", "sheet.png", "existing.png"] : ["png:-"]) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = new TextEncoder().encode("preserve this destination");
    await writeFuseFile(fs, "/existing.png", original);
    const input = new TextEncoder().encode("P3\n3 1\n255\n255 0 0 255 0 0 255 0 0\n");
    await writeFuseFile(fs, "/input.ppm", input);
    const files = new Map([["existing.png", original], ["input.ppm", input]]);
    const args = ["-geometry", "3x3+0+0", "-tile", "1x1", "-gravity", gravity, "input.ppm", output];
    let bytes: Uint8Array | undefined, stderr = "", stdout = "", exitCode: number;
    {
      const result = runMontageCliSync(args, files);
      ({ exitCode, stderr, stdout, stdoutBytes: bytes } = result);
    }
    if (top === undefined) {
      expect(exitCode).toBe(1);
      expect(stderr).toContain(`unrecognized gravity type '${gravity}'`);
      expect(stdout).toBe("");
      expect(bytes?.length ?? 0).toBe(0);
      expect(files.has("sheet.png")).toBe(false);
      expect(files.get("existing.png")).toEqual(original);
      expect((await readFuseDirectory(fs, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "existing.png", type: "file" }, { name: "input.ppm", type: "file" }]);
      expect(await readFuseFile(fs, "/existing.png")).toEqual(original);
    } else {
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const image = decodeImage(bytes!);
      expect([image.width, image.height]).toEqual([3, 3]);
      const expected = new Uint8Array(3 * 3 * 4).fill(255);
      for (let x = 0; x < 3; x++) expected.set([255, 0, 0, 255], (top * 3 + x) * 4);
      expect(Array.from(image.data)).toEqual(Array.from(expected));
    }
  }
});
