import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./iptc-output-fixture.json" with { type: "json" };

// ImageMagick 7.1.2-35 rejects APP1 output from this EXIF/IPTC-tagged JPEG:
// "no APP1 data is available", exit 1, with no output file.
const input = Uint8Array.from(Buffer.from(fixture.jpeg, "hex"));

for (const mode of ["sync", "retained"] as const) {
  it(`rejects missing APP1 without treating EXIF as APP1 or writing files (${mode})`, async () => {
    const sentinel = Uint8Array.of(42);
    const files = new Map([["/tagged.jpg", input.slice()], ["/out.bin", sentinel]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files)
      : runMagickCli(args, { filesystem, cwd: "/" });
    const identify = ["identify", "-format", "%wx%h|%[profiles]|%[orientation]", "/tagged.jpg"];
    expect(await run(identify)).toMatchObject({ exitCode: 0, stdout: "3x3|8bim,exif,iptc|RightTop", stderr: "" });

    for (const args of [
      ["/tagged.jpg", "APP1:out.bin"],
      ["convert", "/tagged.jpg", "app1:/out.bin"],
      ["/tagged.jpg", "-strip", "APP1:/out.bin"],
      ["/tagged.jpg", "-write", "APP1:/out.bin", "/after.png"],
      ["/tagged.jpg", "+write", "app1:/out.bin", "/after.png"],
      ["/tagged.jpg", "APP1:-"]
    ]) {
      const result = await run(args);
      expect(result).toMatchObject({ exitCode: 1, stdout: "" });
      expect(result.stderr).toContain("no APP1 data is available");
      expect(result.stdoutBytes?.length ?? 0).toBe(0);
    }
    for (const limits of [
      ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"],
      ["-limit", "time", "0"]
    ]) {
      const result = await run([...limits, "/tagged.jpg", "APP1:/out.bin"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("resource limit");
    }
    const paths = mode === "sync" ? [...files.keys()]
      : (await readFuseDirectory(filesystem, "/")).map(entry => "/" + new TextDecoder().decode(entry.name));
    expect(paths.sort()).toEqual(["/out.bin", "/tagged.jpg"]);
    for (const [path, bytes] of [["/tagged.jpg", input], ["/out.bin", sentinel]] as const) {
      expect(mode === "sync" ? files.get(path) : await readFuseFile(filesystem, path)).toEqual(bytes);
    }
    expect(await run(identify)).toMatchObject({ exitCode: 0, stdout: "3x3|8bim,exif,iptc|RightTop", stderr: "" });
  });
}

it("rejects APP1 output through the asynchronous Map API", async () => {
  const files = new Map([["/tagged.jpg", input.slice()]]);
  expect(await runMagickCli(["/tagged.jpg", "APP1:out.bin"], files))
    .toMatchObject({ exitCode: 1, stdout: "", stderr: "magick: no APP1 data is available 'out.bin'\n" });
  expect([...files.keys()]).toEqual(["/tagged.jpg"]);
});
