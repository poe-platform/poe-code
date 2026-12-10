import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// exiftool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/ExifTool.jpg.
// SHA256 fdca3287a21453b51e250e67aba836d560e6043559a6e37acb429a03e720e412.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-sensing.jpg", import.meta.url)));

for (const route of ["sync", "buffered", "retained"] as const) {
  it(`reports numeric EXIF SensingMethod only when present (${route})`, async () => {
    for (const value of [2, 1, 8, undefined]) {
      const bytes = jpeg.slice();
      const view = new DataView(bytes.buffer);
      // Little-endian EXIF subIFD: SensingMethod tag and inline SHORT value.
      if (value === undefined) view.setUint16(598, 0xcfff, true);
      else view.setUint16(606, value, true);
      expect(decodeImage(bytes).data).toEqual(decodeImage(jpeg).data);
      const files = new Map([["/input.jpg", bytes]]);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.jpg", bytes);
      const run = async (args: string[]) => {
        if (route === "sync") return runIdentifyCliSync(args, files);
        if (route === "buffered") return runIdentifyCli(args, files);
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
        return { ...result, stdout, stderr };
      };
      const explicit = await run(["-format", "%[exif:SensingMethod]", "/input.jpg"]);
      expect(explicit).toMatchObject({ exitCode: 0, stdout: value === undefined ? "" : String(value) });
      if (value === undefined) expect(explicit.stderr).toContain("unknown image property");
      else expect(explicit.stderr).toBe("");
      expect(await run(["-format", "%[exif:FocalPlaneResolutionUnit]|%[exif:FileSource]|%[exif:SceneType]", "/input.jpg"]))
        .toEqual({ exitCode: 0, stderr: "", stdout: "3|.|." });
      for (const verbose of [false, true]) {
        const result = await run([...(verbose ? ["-verbose"] : ["-format", "%[exif:*]"]), "/input.jpg"]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        if (value === undefined) expect(result.stdout).not.toContain("exif:SensingMethod");
        else expect(result.stdout).toContain(`exif:SensingMethod${verbose ? ": " : "="}${value}\n`);
        for (const [tag, expected] of [["FocalPlaneResolutionUnit", "3"], ["FileSource", "."], ["SceneType", "."]]) {
          expect(result.stdout).toContain(`exif:${tag}${verbose ? ": " : "="}${expected}\n`);
        }
      }
      expect(await readFuseFile(fs, "/input.jpg")).toEqual(bytes);
      expect(files.get("/input.jpg")).toEqual(bytes);
    }
  });
}
