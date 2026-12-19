import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import fixtures from "../../image-ast/src/fixtures/dcx.json" with { type: "json" };
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

for (const retained of [false, true]) {
  it(`converts and identifies DCX by filename and explicit coder (retained=${retained})`, async () => {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>([["/input.dcx", Buffer.from(fixtures.input, "base64")], ["/pages.dcx", Buffer.from(fixtures.twoPages, "base64")]]);
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const context = retained ? { filesystem: fs, cwd: "/" } : files;
    for (const prefix of ["", "dcx:", "DCX:"]) {
      const converted = await runConvertCli([`${prefix}/input.dcx`, "-depth", "8", "/out.png"], context);
      expect(converted).toMatchObject({ exitCode: 0, stderr: "" });
      const image = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
      expect(image).toMatchObject({ width: 64, height: 64 });
      for (const { x, y, rgba } of fixtures.samples) expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
      expect(await runIdentifyCli(["-format", "%m %w %h;", `${prefix}/input.dcx`], context)).toEqual({ exitCode: 0, stdout: "DCX 64 64;", stderr: "" });
      expect(await runIdentifyCli(["-ping", "-format", "%m %w %h;", `${prefix}/pages.dcx`], context)).toEqual({ exitCode: 0, stdout: "DCX 3 2;DCX 1 1;", stderr: "" });
    }
    expect(await runConvertCli(["/pages.dcx", "-depth", "8", "rgba:/pages.raw"], context)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(retained ? await readFuseFile(fs, "/pages.raw") : files.get("/pages.raw")!).toString("hex")).toBe(fixtures.frames.map(frame => frame.rgba).join(""));
    expect(await runConvertCli(["dcx:/pages.dcx[1]", "-depth", "8", "rgba:/selected.raw"], context)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(retained ? await readFuseFile(fs, "/selected.raw") : files.get("/selected.raw")!).toString("hex")).toBe(fixtures.frames[1]!.rgba);
  });
}

it("keeps synchronous DCX conversion and identify in parity", () => {
  const files = new Map<string, Uint8Array>([["pages.dcx", Buffer.from(fixtures.twoPages, "base64")]]);
  expect(runConvertCliSync(["dcx:pages.dcx[1]", "-depth", "8", "rgba:out"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(Buffer.from(files.get("out")!).toString("hex")).toBe(fixtures.frames[1]!.rgba);
  expect(runIdentifyCliSync(["-format", "%m %w %h;", "dcx:pages.dcx"], files)).toEqual({ exitCode: 0, stdout: "DCX 3 2;DCX 1 1;", stderr: "" });
});
