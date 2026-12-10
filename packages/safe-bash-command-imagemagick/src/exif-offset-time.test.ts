import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

// ExifTool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/Google.jpg.
// SHA256 156a7510315a4fb27c97d12a6dedb4e791eaf26e4810458e86b629f862e34651.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-google.jpg", import.meta.url)));

for (const route of ["sync", "buffered", "retained"] as const) {
  it(`exposes EXIF capture-time offsets and preserves pixels and profiles (${route})`, async () => {
    for (const offsets of [["+02:00", "+02:00", "+02:00"], ["-05:30", "+00:00", "+09:45"]]) {
      const bytes = jpeg.slice();
      offsets.forEach((value, index) => bytes.set(new TextEncoder().encode(value), 814 + index * 8));
      const files = new Map([["/input.jpg", bytes]]);
      expect(runMagickCliSync(["/input.jpg", "/output.png"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const original = decodeImage(bytes), output = decodeImage(files.get("/output.png")!);
      expect(output.data).toEqual(original.data);
      // Conversion updates stale capture dimensions to the fixture's 8x8 raster.
      const expectedExif = original.exif!.slice();
      const dimensions = new DataView(expectedExif.buffer);
      dimensions.setUint16(534, 8, true);
      dimensions.setUint16(546, 8, true);
      expect(output.exif).toEqual(expectedExif);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      for (const [path, data] of files) await writeFuseFile(fs, path, data);
      const run = async (args: string[]) => {
        if (route === "sync") return runIdentifyCliSync(args, files);
        if (route === "buffered") return runIdentifyCli(args, files);
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
        return { ...result, stdout, stderr };
      };
      const properties = { OffsetTime: offsets[0]!, OffsetTimeOriginal: offsets[1]!, OffsetTimeDigitized: offsets[2]!, DateTimeOriginal: "2023:10:06 22:53:51", SubSecTimeOriginal: "724", Make: "Google", Model: "Pixel 8 Pro" };
      for (const path of files.keys()) {
        for (const ping of [[], ["-ping"]]) {
          expect(await run([...ping, "-format", Object.keys(properties).map(tag => `%[EXIF:${tag}]`).join("|"), path]))
            .toEqual({ exitCode: 0, stderr: "", stdout: Object.values(properties).join("|") });
          for (const verbose of [false, true]) {
            const all = await run([...ping, ...(verbose ? ["-verbose"] : ["-format", "%[exif:*]"]), path]);
            expect(all).toMatchObject({ exitCode: 0, stderr: "" });
            for (const [tag, value] of Object.entries(properties)) expect(all.stdout).toContain(`exif:${tag}${verbose ? ": " : "="}${value}\n`);
          }
        }
      }
      for (const removal of [["-strip"], ["+profile", "exif"]]) {
        expect(runMagickCliSync(["/input.jpg", ...removal, "/removed.png"], files))
          .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(decodeImage(files.get("/removed.png")!).exif).toBeUndefined();
        await writeFuseFile(fs, "/removed.png", files.get("/removed.png")!);
        const tags = ["OffsetTime", "OffsetTimeOriginal", "OffsetTimeDigitized"];
        expect(await run(["-format", tags.map(tag => `%[EXIF:${tag}]`).join("|"), "/removed.png"]))
          .toEqual({ exitCode: 0, stdout: "||", stderr: tags.map(tag => `identify: unknown image property '%[EXIF:${tag}]'\n`).join("") });
      }
      expect(await readFuseFile(fs, "/input.jpg")).toEqual(bytes);
    }
  });
}
