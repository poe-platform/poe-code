import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli } from "./index.js";
import fixtures from "../../../tests/fixtures/media/rla-input-fixtures.json" with { type: "json" };

for (const [name, fixture] of Object.entries(fixtures)) {
  for (const retained of [false, true]) {
    it(`reads ${name} by suffix and prefix (${retained ? "SafeFS" : "Map"})`, async () => {
      const bytes = Buffer.from(fixture.input, "hex"), original = Buffer.from(bytes);
      const files = new Map<string, Uint8Array>([["/in.rla", bytes]]), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.rla", bytes);
        for (const input of ["/in.rla", "RLA:/in.rla"]) {
          const args = [input, "-depth", "8", "RGBA:/out.raw"];
          const result = await runConvertCli(args, retained ? { filesystem: fs, cwd: "/" } : files);
          expect(result).toMatchObject({ exitCode: 0, stderr: "" });
          expect(Buffer.from(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!).toString("hex")).toBe(fixture.rgba);
          expect(Buffer.from(retained ? await readFuseFile(fs, "/in.rla") : files.get("/in.rla")!)).toEqual(original);
          expect(await runIdentifyCli(["-format", "%m %w %h", input], retained ? { filesystem: fs, cwd: "/" } : files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "RLA 2 2" });
        }
      } finally { await fs.destroy(); }
    });
  }
}

it("supports the synchronous prefix route", () => {
  const fixture = fixtures["RLA-rgba-suffix"], files = new Map([["/in.rla", Buffer.from(fixture.input, "hex")]]);
  const result = runConvertCliSync(["RLA:/in.rla", "-depth", "8", "RGBA:-"], files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(fixture.rgba);
});

for (const retained of [false, true]) {
  it(`preserves input and existing output on malformed RLA and resource denial (${retained})`, async () => {
    const fs = createMemoryFuseFileSystem(), bytes = Buffer.from(fixtures["RLA-rgba-suffix"].input, "hex");
    try {
      for (const limits of [[], ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
        const input = limits.length ? bytes : bytes.subarray(0, -1), output = Uint8Array.of(42);
        const files = new Map<string, Uint8Array>([["/in.rla", input], ["/out.raw", output]]);
        await writeFuseFile(fs, "/in.rla", input); await writeFuseFile(fs, "/out.raw", output);
        const result = await runConvertCli([...limits, "RLA:/in.rla", "-depth", "8", "RGBA:/out.raw"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(output);
        expect(Buffer.from(retained ? await readFuseFile(fs, "/in.rla") : files.get("/in.rla")!)).toEqual(input);
      }
    } finally { await fs.destroy(); }
  });
}
