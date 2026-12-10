import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

// exiftool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/Minolta.jpg.
// SHA256 adddfd71a847396fce34bce473bb800cde31bc8fb4eb4ad5ec2f0fcf26e6cbad.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-subject.jpg", import.meta.url)));

for (const route of ["sync", "buffered", "retained"] as const) {
  it(`reports original and edited EXIF subject values (${route})`, async () => {
    for (const edited of [false, true]) {
      const bytes = jpeg.slice();
      if (edited) {
        // Big-endian EXIF IFD: inline range SHORT and four out-of-line area SHORTs.
        const view = new DataView(bytes.buffer);
        view.setUint16(686, 3);
        [10, 20, 30, 40].forEach((value, index) => view.setUint16(782 + index * 2, value));
        bytes.set(new TextEncoder().encode("QA camera\0"), 196);
      }
      const files = new Map([["/input.jpg", bytes]]);
      expect(runMagickCliSync(["/input.jpg", "-strip", "/stripped.png"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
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
      const properties = {
        SubjectDistanceRange: edited ? "3" : "2",
        SubjectArea: edited ? "10,20,30,40" : "960,960,320,192",
        Model: edited ? "QA camera" : "DiMAGE 7i"
      };
      const format = Object.keys(properties).map(tag => `%[exif:${tag}]`).join("|");
      expect(await run(["-format", format, "/input.jpg"]))
        .toEqual({ exitCode: 0, stderr: "", stdout: Object.values(properties).join("|") });
      for (const verbose of [false, true]) {
        const args = verbose ? ["-verbose"] : ["-format", "%[exif:*]"];
        const result = await run([...args, "/input.jpg"]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const [tag, value] of Object.entries(properties)) {
          expect(result.stdout).toContain(`exif:${tag}${verbose ? ": " : "="}${value}\n`);
        }
        const stripped = await run([...args, "/stripped.png"]);
        expect(stripped).toMatchObject({ exitCode: 0, stderr: "" });
        expect(stripped.stdout).not.toContain("exif:");
      }
      expect(await run(["-quiet", "-format", format, "/stripped.png"]))
        .toEqual({ exitCode: 0, stderr: "", stdout: "||" });
      expect(await readFuseFile(fs, "/input.jpg")).toEqual(bytes);
      expect(files.get("/input.jpg")).toEqual(bytes);
    }
  });
}
