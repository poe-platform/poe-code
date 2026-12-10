import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosName, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

const original = readFileSync(
  new URL("../../pdf-ast/src/fixtures/pdfjs-issue6931_reduced.pdf", import.meta.url)
);
it.each(["retained", "async", "sync"])(
  "%s extracts unchanged dark samples regardless of page transfer",
  async (route) => {
    const outputs: Uint8Array[] = [];
    for (const identity of [false, true]) {
      const doc = PdfDocument.load(original),
        gs = doc.cos.objects.get(10)!.value;
      if (gs.kind !== "dict") throw Error("Missing graphics state");
      if (identity) dictSet(gs, "TR", cosName("Identity"));
      const input = identity ? doc.save() : original,
        files = new Map<string, Uint8Array>([["input.pdf", input]]);
      const argv = ["-png", "input.pdf", "image"];
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/input.pdf", input);
        const argumentValues = createCommandArguments(argv);
        const result = await createPdfimagesCommand().execute({
          command: "pdfimages",
          args: argumentValues.args,
          argumentValues,
          cwd: "/",
          env: { TMPDIR: "/scratch" },
          fs:fs,
          signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: {
            async write(bytes) {
              throw Error(new TextDecoder().decode(bytes));
            }
          }
        });
        expect(result.exitCode).toBe(0);
        files.set("image-000.png", await readFuseFile(fs, "/image-000.png"));
      } else
        expect(
          (await (route === "async" ? runPdfimagesCli : runPdfimagesCliSync)(argv, files)).exitCode
        ).toBe(0);
      const bytes = files.get("image-000.png")!,
        image = decodePng(bytes);
      expect([image.width, image.height]).toEqual([1608, 546]);
      expect([...image.data.slice(0, 4)]).toEqual([2, 2, 2, 255]);
      outputs.push(bytes);
    }
    expect(outputs[0]).toEqual(outputs[1]);
  }
);
