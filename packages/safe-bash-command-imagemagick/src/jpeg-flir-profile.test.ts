import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ExifTool t/images/FLIR.jpg at 3d7a0538324e9b04aa8930201b007009491321d2.
const input = readFileSync(new URL("../../image-ast/src/fixtures/jpeg-flir.jpg", import.meta.url));
const profile = Uint8Array.from(input.subarray(3190, 7089));

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`preserves FLIR APP1 bytes and honors explicit profile removal (${mode})`, async () => {
    expect(createHash("sha256").update(input).digest("hex")).toBe("3e217e288a21ac765cfe0e4f072e98efc84310bc574464a64a41e6a6ae1a90b9");
    expect(createHash("sha256").update(profile).digest("hex")).toBe("b58a38ca427a21c9b6dee73e680c587538537ffb3a190b9354afc3b4b762bf7a");
    const files = new Map<string, Uint8Array>([["/input.jpg", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", input);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
      let stdout = "", stderr = "";
      const result = await createMagickCommand().execute({
        command: "magick", args, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stdout, stderr };
    };
    const read = async (name: string) => mode === "retained" || mode === "command" ? readFuseFile(filesystem, name) : files.get(name)!;
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%[profiles]", "/input.jpg"]))
        .toMatchObject({ exitCode: 0, stdout: "app1,exif", stderr: "" });
    }
    expect((await run(["identify", "-verbose", "/input.jpg"])).stdout).toContain("Profile-app1: 3899 bytes");
    for (const format of ["jpg", "png"]) {
      for (const options of [[], ["-resize", "16x16"], ["-auto-orient"], ["-flip"], ["+profile", "exif"]]) {
        expect(await run(["/input.jpg", ...options, `/output.${format}`])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(readImageMetadata(await read(`/output.${format}`)).app1).toEqual(profile);
        expect(await run([`/output.${format}`, "/roundtrip.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(readImageMetadata(await read("/roundtrip.jpg")).app1).toEqual(profile);
      }
      for (const source of ["/input.jpg", `/output.${format}`]) for (const options of [["-strip"], ["+profile", "app1"], ["+profile", "*"], ["-thumbnail", "4x4"]]) {
        expect(await run([source, ...options, `/removed.${format}`])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(readImageMetadata(await read(`/removed.${format}`)).app1?.length, `${format} ${options.join(" ")}`).toBeUndefined();
      }
    }
    for (const [name, control, profiles] of [
      ["without-flir", Buffer.concat([input.subarray(0, 3186), input.subarray(7089)]), "exif"],
      ["without-exif", Buffer.concat([input.subarray(0, 20), input.subarray(3186)]), "app1"]
    ] as const) {
      files.set(`/${name}.jpg`, control);
      await writeFuseFile(filesystem, `/${name}.jpg`, control);
      expect(await run(["identify", "-format", "%[profiles]", `/${name}.jpg`])).toMatchObject({ exitCode: 0, stdout: profiles });
      expect(await run([`/${name}.jpg`, "/control.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
      expect(readImageMetadata(await read("/control.jpg")).app1).toEqual(name === "without-flir" ? undefined : profile);
    }
  });
}
