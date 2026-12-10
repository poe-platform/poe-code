import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runConvertCli, runConvertCliSync } from "./index.js";

for (const route of ["command", "buffered", "retained", "sync"])
  for (const ping of [false, true])
    for (const orientation of ["no-profile", "no-tag", 7, 0, 9] as const)
      for (const quiet of [false, true])
        for (const regard of [false, true]) {
          it(`queries EXIF Orientation (${route}, ping=${ping}, ${orientation}, quiet=${quiet}, regard=${regard})`, async () => {
            let bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).jpeg().toBuffer();
            if (orientation !== "no-profile") {
              // Independent IFD0 with either Orientation or XResolution, so the profile remains present.
              const profile = new Uint8Array(26), view = new DataView(profile.buffer);
              profile.set([73, 73, 42, 0, 8, 0, 0, 0]);
              view.setUint16(8, 1, true);
              view.setUint16(10, orientation === "no-tag" ? 282 : 274, true);
              view.setUint16(12, 3, true);
              view.setUint32(14, 1, true);
              view.setUint16(18, orientation === "no-tag" ? 72 : orientation, true);
              bytes = Buffer.from([...bytes.subarray(0, 2), 255, 225, 0, 34, 69, 120, 105, 102, 0, 0, ...profile, ...bytes.subarray(2)]);
            }
            const files = new Map([["/input.jpg", bytes]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/input.jpg", bytes);
            for (const property of ["Orientation", "Make"]) {
              const args = [...(ping ? ["-ping"] : []), ...(quiet ? ["-quiet"] : []), ...(regard ? ["-regard-warnings"] : []), "-format", `%[EXIF:${property}]\\n`, "/input.jpg"];
              let stdout = "", stderr = "";
              const argumentValues = createCommandArguments(args);
              const result = route === "command" ? { ...await createIdentifyCommand().execute({
                command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
              }), stdout, stderr } : route === "sync" ? runIdentifyCliSync(args, files)
                : await runIdentifyCli(args, route === "retained" ? { filesystem: fs, cwd: "/" } : files);
              const present = property === "Orientation" && typeof orientation === "number";
              expect(result).toEqual({
                exitCode: !present && regard ? 1 : 0,
                stdout: `${present ? orientation : ""}\n`,
                stderr: !present && !quiet ? `identify: unknown image property '%[EXIF:${property}]'\n` : ""
              });
            }
          });
        }

for (const sync of [false, true]) {
  it(`accepts an explicitly set Orientation without a profile (sync=${sync})`, async () => {
    const args = ["-regard-warnings", "xc:red", "-set", "EXIF:Orientation", "6", "-format", "%[EXIF:Orientation]\\n", "info:"];
    expect(sync ? runConvertCliSync(args, new Map()) : await runConvertCli(args, new Map()))
      .toEqual({ exitCode: 0, stdout: "6\n", stderr: "" });
  });
}
