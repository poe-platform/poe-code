import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runMagickCliSync } from "./index.js";

for (const retained of [false, true]) for (const alpha of [false, true]) {
  it(`writes native one-bit grayscale PAM, alpha=${alpha}, retained=${retained}`, async () => {
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 4\nHEIGHT 2\nDEPTH 2\nMAXVAL 255\nTUPLTYPE GRAYSCALE_ALPHA\nENDHDR\n"),
      Buffer.from([0, 255, 1, 0, 17, 1, 63, 85, 127, 127, 128, 128, 254, 170, 255, 254])
    ]);
    const args = ["/in.pam", ...(alpha ? [] : ["-alpha", "off"]), "-depth", "1", "/out.pam"];
    const expected = Buffer.concat([
      Buffer.from(`P7\nWIDTH 4\nHEIGHT 2\nDEPTH ${alpha ? 2 : 1}\nMAXVAL 1\nTUPLTYPE BLACKANDWHITE${alpha ? "_ALPHA" : ""}\nENDHDR\n`),
      Buffer.from(alpha ? [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1] : [0, 0, 0, 0, 0, 1, 1, 1])
    ]);
    if (!retained) {
      const files = new Map<string, Uint8Array>([["/in.pam", input]]);
      expect(runMagickCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(Buffer.from(files.get("/out.pam")!)).toEqual(expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    let stderr = "";
    const argumentValues = createCommandArguments(args);
    const result = await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect({ ...result, stderr }).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(await readFuseFile(fs, "/out.pam"))).toEqual(expected);
  });
}
