import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { identifyDisplayMetadata } from "./identify-file.js";
import { readImageMetadata } from "@poe-code/image-ast/portable";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Generated with ImageMagick: magick -size 16x16 xc:#4080c0 valid.heic
const original = readFileSync(new URL("../../image-ast/src/fixtures/heif/clean-aperture.heic", import.meta.url));
for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  for (const ping of [false, true]) for (const formatted of [false, true]) {
    if (formatted && !ping) continue;
    it(`identifies primary clean aperture (${mode}, ping=${ping}, format=${formatted})`, async () => {
      const full = Buffer.from(original), crop = Buffer.from(original), unassociated = Buffer.from(original);
      for (const [offset, value] of [[316, 64], [324, 64], [332, 0], [340, 0]]) full.writeInt32BE(value!, offset);
      for (const [offset, value] of [[316, 32], [324, 8], [332, -32], [340, -56]]) crop.writeInt32BE(value!, offset);
      unassociated[386] = 0;
      const files = new Map([["/valid.heic", original], ["/full.heic", full], ["/crop.heic", crop], ["/unassociated.heic", unassociated]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
      const args = [...(ping ? ["-ping"] : []), ...(formatted ? ["-format", "%w|%h|%[orientation]\\n"] : []), ...files.keys()];
      let stdout = "", stderr = "";
      const argumentValues = createCommandArguments(args);
      const result = mode === "command" ? { ...await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }), stdout, stderr } : mode === "sync" ? runIdentifyCliSync(args, files)
        : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      if (formatted) expect(result.stdout).toBe("16|16|TopLeft\n64|64|TopLeft\n32|8|TopLeft\n64|64|TopLeft\n");
      else for (const [index, geometry] of ["16x16", "64x64", "32x8", "64x64"].entries())
        expect(result.stdout.split("\n")[index]).toContain(`HEIC ${geometry} `);
    });
  }
}

for (let orientation = 1; orientation <= 8; orientation++) {
  it(`applies clean aperture before orientation ${orientation}`, () => {
    const bytes = Buffer.from(original);
    bytes.writeUInt32BE(32, 316);
    bytes.writeUInt32BE(8, 324);
    bytes.writeInt32BE(-32, 332);
    bytes.writeInt32BE(-56, 340);
    const metadata = readImageMetadata(bytes);
    expect(identifyDisplayMetadata({ ...metadata, orientation })).toMatchObject({
      width: orientation >= 5 ? 8 : 32, height: orientation >= 5 ? 32 : 8, orientation: 1
    });
    expect(metadata).toMatchObject({ width: 64, height: 64 });
  });
}
