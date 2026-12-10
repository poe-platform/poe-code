import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

// exiftool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/OlympusE1.jpg.
// SHA256 7d76d6421265420326bb43845e15732c45d1ffe5866df2a63553ae0bc8e228f8.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-olympus-e1.jpg", import.meta.url)));

for (const route of ["sync", "buffered", "retained"] as const) {
  it(`exposes MakerNote and PrintImageMatching EXIF tags and preserves pixels and profiles (${route})`, async () => {
    const bytes = jpeg.slice();
    const files = new Map([["/input.jpg", bytes]]);
    expect(runMagickCliSync(["/input.jpg", "/output.png"], files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(decodeImage(files.get("/output.png")!).data).toEqual(decodeImage(jpeg).data);
    const originalExif = decodeImage(jpeg).exif!;
    const outputExif = decodeImage(files.get("/output.png")!).exif!;
    // Conversion updates EXIF pixel dimensions; both opaque payloads stay intact.
    expect(outputExif.subarray(300, 544)).toEqual(originalExif.subarray(300, 544));
    expect(outputExif.subarray(1002, 6818)).toEqual(originalExif.subarray(1002, 6818));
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
    const properties = { MakerNote: "OLYMP", PrintImageMatching: "PrintIM", Make: "OLYMPUS CORPORATION    " };
    for (const path of files.keys()) {
      for (const ping of [[], ["-ping"]]) {
        expect(await run([...ping, "-format", Object.keys(properties).map(tag => `%[exif:${tag}]`).join("|"), path]))
          .toEqual({ exitCode: 0, stderr: "", stdout: Object.values(properties).join("|") });
        for (const verbose of [false, true]) {
          const result = await run([...ping, ...(verbose ? ["-verbose"] : ["-format", "%[exif:*]"]), path]);
          expect(result).toMatchObject({ exitCode: 0, stderr: "" });
          for (const [tag, value] of Object.entries(properties)) {
            expect(result.stdout).toContain(`exif:${tag}${verbose ? ": " : "="}${value}\n`);
          }
        }
      }
    }
    expect(await readFuseFile(fs, "/input.jpg")).toEqual(bytes);
    expect(files.get("/input.jpg")).toEqual(bytes);
  });
}
