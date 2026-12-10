import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("../../image-ast/src/fixtures/avif/mini.avif", import.meta.url));
for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) for (const ping of [false, true]) for (const subject of ["Mini Test", "Mini Edit"]) {
    it(`requires ping for compact AVIF ICC and XMP without decoding (${command}, ${mode}, ping=${ping}, ${subject})`, async () => {
      const bytes = Buffer.from(avif);
      bytes.write(subject, bytes.indexOf("Mini Test"));
      const files = new Map([["/input.avif", bytes]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.avif", bytes);
      const args = [...(command === "magick" ? ["identify"] : []), ...(ping ? ["-ping"] : []), "-format",
        "%m|%w|%h|%z|%[colorspace]|%[profiles]|%[icc:description]\\n", "/input.avif"];
      const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;
      const async = command === "magick" ? runMagickCli : runIdentifyCli;
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = mode === "command" ? { ...await (command === "magick" ? createMagickCommand() : createIdentifyCommand()).execute({
        command, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }), stdout, stderr } : mode === "sync" ? sync(args, files) : await async(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      if (ping) expect(result).toEqual({ exitCode: 0,
        stdout: "AVIF|8|8|8|sRGB|icc,xmp|Nikon Adobe RGB 4.0.0.3000\n", stderr: "" });
      else {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
      }
    });
  }
}

for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  it(`rejects pixel conversion of the metadata-rich AVIF without replacing output (${mode})`, async () => {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/input.avif", avif], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.avif", "/out.png"];
    const argumentValues = createCommandArguments(args);
    let stderr = "";
    const result = mode === "command" ? { ...await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }), stderr } : mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
    expect(files.get("/out.png")).toEqual(previous);
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
  });
}
