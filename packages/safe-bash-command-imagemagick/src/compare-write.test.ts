import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runCompareCli, runCompareCliSync } from "./index.js";

  for (const equal of [false, true]) {
    for (const position of ["first", "second"] as const) {
    it(`sync compare writes the current operand without consuming it (equal=${equal}, operand=${position})`, async () => {
      const samples = [20, 100, 210, 60, 160, 230];
      const other = [20, 100, 210, 60, 140, 230];
      const pgm = (values: number[]) => Uint8Array.from([...new TextEncoder().encode("P5\n3 2\n255\n"), ...values]);
      const files = new Map([["body.pgm", pgm(samples)], ["other.pgm", pgm(other)],
        ["snapshot.pgm", new TextEncoder().encode("KEEP")], ["diff.pgm", new TextEncoder().encode("KEEP")]]);

      const first = equal ? "other.pgm" : "body.pgm";
      const args = ["-metric", "RMSE", ...(position === "first"
        ? ["(", first, "-write", "snapshot.pgm", ")", "other.pgm"]
        : [first, "(", "other.pgm", "-write", "snapshot.pgm", ")"]), "diff.pgm"];

      const result = runCompareCliSync(args, files);
      expect({ ...result, stderr: result.stderr.trim() }).toEqual({ exitCode: equal ? 0 : 1, stdout: "", stderr: equal ? "0 (0)" : "2098.4 (0.0320195)" });
      for (const [path, expected] of [["snapshot.pgm", equal || position === "second" ? other : samples],
        ["diff.pgm", [208, 224, 246, 216, equal ? 232 : 56, 250]]] as const) {
        const image = decodeImage(files.get(path)!);
        expect([image.width, image.height]).toEqual([3, 2]);
        expect([...image.data]).toEqual(expected.flatMap(value => [value, value, value, 255]));
      }
    });
    }
  }

for (const retained of [false, true]) {
  it(`publishes snapshots when the diff is discarded (retained=${retained})`, async () => {
    const input = Uint8Array.from([...new TextEncoder().encode("P5\n1 1\n65535\n"), 0x12, 0x34]);
    const files = new Map([["input.pgm", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.pgm", input);
    const result = await runCompareCli(["(", "input.pgm", "-write", "snapshot.png", ")", "snapshot.png", "null:"],
      retained ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "0 (0)" });
    const snapshot = decodeImage(retained ? await readFuseFile(filesystem, "/snapshot.png") : files.get("snapshot.png")!);
    expect([...snapshot.data16!]).toEqual([0x1234, 0x1234, 0x1234, 65535]);
  });

  it(`rejects -write without a destination (retained=${retained})`, async () => {
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    expect(await runCompareCli(["xc:red", "xc:red", "-write"], retained
      ? { filesystem: (fixtureFs1), cwd: "/" } : new Map())).toEqual({
        exitCode: 2, stdout: "", stderr: "compare: missing an argument for option '-write'\n"
      });
  });
}

  for (const output of ["diff.pgm", "null:"]) {
    it(`sync returns snapshot bytes on stdout with diff ${output}`, async () => {
      const input = Uint8Array.from([...new TextEncoder().encode("P5\n1 1\n255\n"), 37]);
      const files = new Map([["input.pgm", input]]);

      const args = ["(", "input.pgm", "-write", "pgm:-", ")", "input.pgm", output];
      const result = runCompareCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "0 (0)" });
      expect([...decodeImage(result.stdoutBytes!).data]).toEqual([37, 37, 37, 255]);
    });
  }
