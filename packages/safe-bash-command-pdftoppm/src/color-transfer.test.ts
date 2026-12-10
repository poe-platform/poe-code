import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosName, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const original = readFileSync(
  new URL("../../pdf-ast/src/fixtures/pdfjs-issue6931_reduced.pdf", import.meta.url)
);
for (const route of ["retained", "async", "sync"]) {
  it(`${route} paints sampled per-channel transfers and keeps Identity dark`, async () => {
    for (const identity of [false, true]) {
      const doc = PdfDocument.load(original);
      const gs = doc.cos.objects.get(10)!.value;
      if (gs.kind !== "dict") throw Error("Missing graphics state");
      if (identity) dictSet(gs, "TR", cosName("Identity"));
      const input = identity ? doc.save() : original;
      const files = new Map<string, Uint8Array>([["input.pdf", input]]);
      const argv = ["-scale-to", "1200", "-png", "-singlefile", "input.pdf", "page"];
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.pdf", input);
        const argumentValues = createCommandArguments(argv);
        const result = await createPdftoppmCommand().execute({
          command: "pdftoppm",
          args: argumentValues.args,
          argumentValues,
          cwd: "/",
          env: {},
          fs:fs,
          signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write() {} }
        });
        expect(result.exitCode).toBe(0);
        files.set("page.png", await readFuseFile(fs, "/page.png"));
      } else {
        const run = route === "async" ? runPdftoppmCli : runPdftoppmCliSync;
        expect((await run(argv, files)).exitCode).toBe(0);
      }
      const image = decodePng(files.get("page.png")!);
      expect([image.width, image.height]).toEqual([928, 1200]);
      const pixel = (x: number, y: number) => [
        ...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)
      ];
      expect(pixel(800, 500)).toEqual(identity ? [2, 2, 2] : [253, 253, 253]);
      if (!identity) expect(pixel(800, 465)).toEqual([225, 0, 25]);
      expect(pixel(500, 500)).toEqual([255, 255, 255]);
    }
  });
}
