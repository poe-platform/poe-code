import { readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import fixtures from "../../../tests/fixtures/media/webp-icc.json" with { type: "json" };
import { runConvertCli, runIdentifyCli } from "./index.js";

// Independently encoded by ImageMagick/libwebp; PNG is the preservation control.
for (const kind of ["lossless", "lossy", "png"] as const) {
  for (const mode of ["buffered", "retained"] as const) {
    it.each([[], ["-strip"], ["+profile", "icc"], ["+profile", "*"]])(
      `preserves or removes ICC from ${kind} input, ${mode}: %j`, async (...options) => {
        const input = new Uint8Array(Buffer.from(fixtures[kind], "base64"));
        const files = new Map([["/input", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input", input);
        const context = mode === "buffered" ? files : { filesystem: fs, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%[profiles]", "/input"], context))
          .toEqual({ exitCode: 0, stdout: "icc", stderr: "" });
        expect(await runConvertCli(["/input", ...options, "/output.png"], context))
          .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = mode === "buffered" ? files.get("/output.png")! : await readFuseFile(fs, "/output.png");
        expect(readImageMetadata(output).icc).toEqual(options.length ? undefined : new Uint8Array(Buffer.from(fixtures.icc, "base64")));
      }
    );
  }
}
