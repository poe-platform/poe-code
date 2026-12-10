import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/exif_gps.jpg.
// SHA256 360eb3ce66533146584aa66576130c5ab98c763b7c7f51898892e7eaa7dcab49.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-gps.jpg", import.meta.url)));

for (const route of ["sync", "buffered", "retained"] as const) {
  it(`exposes standard EXIF tags and preserves pixels and profiles (${route})`, async () => {
    for (const iso of [4294967295, 400]) {
      const bytes = jpeg.slice();
      new DataView(bytes.buffer).setUint32(249, iso);
      const files = new Map([["/input.jpg", bytes]]);
      expect(runMagickCliSync(["/input.jpg", "-auto-orient", "/output.png"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(decodeImage(files.get("/output.png")!).data).toEqual(decodeImage(jpeg).data);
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
      const properties = { ISOSpeed: String(iso), BitsPerSample: "24, 24, 24", JPEGInterchangeFormatLength: "4294967295", OECF: "������", Make: "Make" };
      for (const path of files.keys()) {
        for (const ping of [[], ["-ping"]]) {
          expect(await run([...ping, "-format", Object.keys(properties).map(tag => `%[exif:${tag}]`).join("|"), path]))
            .toEqual({ exitCode: 0, stderr: "", stdout: Object.values(properties).join("|") });
          const all = await run([...ping, "-format", "%[exif:*]", path]);
          expect(all).toMatchObject({ exitCode: 0, stderr: "" });
          for (const [tag, value] of Object.entries(properties)) expect(all.stdout).toContain(`exif:${tag}=${value}\n`);
        }
      }
      expect(await readFuseFile(fs, "/input.jpg")).toEqual(bytes);
    }
  });
}
