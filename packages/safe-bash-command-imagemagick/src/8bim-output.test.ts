import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./8bim-output.json" with { type: "json" };

// Independently authored JPEG APP13 resource 0x0404 and APP1 orientation 6.
// Recorded ImageMagick 7.1.2-35 extraction contains the resource, without APP13 framing.
const input = Uint8Array.from(Buffer.from(fixture.jpeg, "hex"));
const profile = Uint8Array.from(Buffer.from(fixture.photoshop, "hex"));

for (const mode of ["sync", "retained"] as const) {
  it(`extracts existing Photoshop resources without changing the image (${mode})`, async () => {
    const files = new Map([["/tagged.jpg", input.slice()]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/tagged.jpg", input);
    const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files)
      : runMagickCli(args, { filesystem, cwd: "/" });
    const read = (path: string) => mode === "sync" ? files.get(path) : readFuseFile(filesystem, path);
    const control = ["-format", "%wx%h|%[profiles]|%[EXIF:Orientation]", "info:"];
    expect(await run(["/tagged.jpg", ...control])).toMatchObject({ exitCode: 0, stdout: "3x3|8bim,exif,iptc|6", stderr: "" });
    expect(await run(["/tagged.jpg", "8BIM:/out.bin"])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(await read("/out.bin")).toEqual(profile);
    expect(files.has("8BIM:/out.bin")).toBe(false);
    expect(await read("/tagged.jpg")).toEqual(input);
    expect(await run(["/tagged.jpg", "-write", "8bim:/copy.bin", ...control]))
      .toMatchObject({ exitCode: 0, stdout: "3x3|8bim,exif,iptc|6", stderr: "" });
    expect(await read("/copy.bin")).toEqual(profile);
    const stdout = await run(["/tagged.jpg", "8BIM:-"]);
    expect(stdout).toMatchObject({ exitCode: 0, stdout: "", stderr: "", stdoutBytes: profile });
  });
}

for (const mode of ["sync", "retained"] as const) {
  it.each([["-strip"], ["+profile", "8bim"]])(`preserves the destination when Photoshop data was removed (${mode}, %j)`, async (...options) => {
    const sentinel = Uint8Array.of(42);
    const files = new Map([["/tagged.jpg", input.slice()], ["/out.bin", sentinel]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/tagged.jpg", ...options, "8BIM:/out.bin"];
    const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("no 8BIM data is available");
    expect(mode === "sync" ? files.get("/out.bin") : await readFuseFile(filesystem, "/out.bin")).toEqual(sentinel);
  });
}
