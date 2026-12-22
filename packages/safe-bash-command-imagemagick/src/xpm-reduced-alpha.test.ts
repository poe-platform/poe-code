import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output; no native runtime is needed.
const input = Buffer.concat([
  Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
  Buffer.from([32, 64, 96, 0, 255, 0, 0, 1, 0, 255, 0, 127,
    0, 0, 255, 128, 32, 64, 96, 254, 255, 255, 255, 255])
]);

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`preserves reduced XPM palette transparency and raw RGBA precision (${mode})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.pam", input);
    const args = ["/input.pam", "+dither", "-colors", "2", "-write", "xpm:/out.raw",
      "-depth", "16", "-endian", "MSB", "rgba:/control.raw"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const control = mode === "retained" ? await readFuseFile(filesystem, "/control.raw") : files.get("/control.raw")!;
    expect(Buffer.from(control).toString("hex")).toBe("0200fdff00002ad5".repeat(4) + "734a8019c059d52a".repeat(2));
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(new TextDecoder().decode(output)).toBe(`/* XPM */
static char *out[] = {
/* columns rows colors chars-per-pixel */
"3 2 2 1 ",
"  c #02FD00",
". c None",
/* pixels */
"   ",
" .."
};
`);
    expect(decodeImage(output).data).toEqual(Uint8Array.from([
      ...Array.from({ length: 4 }, () => [2, 253, 0, 255]).flat(), 0, 0, 0, 0, 0, 0, 0, 0
    ]));
  });

  it(`keeps direct partial-alpha XPM conversion unchanged (${mode})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.pam", input);
    const args = ["/input.pam", "xpm:/out.raw"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(new TextDecoder().decode(output)).toContain('"  c None",\n". c #204060",\n"X c blue",\n"o c white",\n/* pixels */\n"   ",\n"X.o"');
  });
}
