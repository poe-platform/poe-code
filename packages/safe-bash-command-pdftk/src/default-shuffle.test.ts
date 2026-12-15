import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

const shuffled = [101, 201, 102, 202, 103, 203, 104, 105];
const concatenated = [101, 102, 103, 104, 105, 201, 202, 203];
const cases = [
  { args: ["a.pdf", "b.pdf", "shuffle"], widths: shuffled },
  { args: ["Z=a.pdf", "A=b.pdf", "shuffle"], widths: shuffled },
  { args: ["A=a.pdf", "B=b.pdf", "shuffle", "A", "B"], widths: shuffled },
  { args: ["a.pdf", "b.pdf", "cat"], widths: concatenated },
  { args: ["Z=a.pdf", "A=b.pdf", "cat"], widths: concatenated },
  { args: ["a.pdf", "shuffle"], widths: [101, 102, 103, 104, 105] },
  { args: ["empty.pdf", "b.pdf", "shuffle"], widths: [201, 202, 203] },
];

for (const mode of ["buffered", "retained"]) {
  it.each(cases)(`${mode}: $args preserves page order`, async ({ args, widths }) => {
    const files = new Map<string, Uint8Array>();
    for (const [name, count, base] of [["a.pdf", 5, 100], ["b.pdf", 3, 200], ["empty.pdf", 0, 0]] as const) {
      const doc = PdfDocument.create();
      for (let page = 1; page <= count; page++) doc.addPage([base + page, 300]);
      files.set(name, doc.save());
    }
    const originals = new Map([...files].map(([name, bytes]) => [name, bytes.slice()]));
    const argv = [...args, "output", "out.pdf"];
    let output: Uint8Array;
    if (mode === "buffered") {
      const result = runPdftkCliSync(argv, files);
      expect(result.exitCode, result.stderr).toBe(0);
      output = files.get("out.pdf")!;
      for (const [name, bytes] of originals) expect(files.get(name)).toEqual(bytes);
    } else {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const carrier = createCommandArguments(argv);
      let stderr = "";
      const result = await createPdftkCommand().execute({
        command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect(result.exitCode, stderr).toBe(0);
      output = await readFuseFile(fs, "/out.pdf");
      for (const [name, bytes] of originals) expect(await readFuseFile(fs, `/${name}`)).toEqual(bytes);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
    expect(PdfDocument.load(output).getPages().map(page => page.getMediaBox()[2])).toEqual(widths);
  });
}

it("interleaves default ranges through the async buffered API", async () => {
  const a = PdfDocument.create(), b = PdfDocument.create();
  a.addPage([101, 300]); a.addPage([102, 300]); b.addPage([201, 300]);
  const files = new Map([["a.pdf", a.save()], ["b.pdf", b.save()]]);
  const result = await runPdftkCli(["a.pdf", "b.pdf", "shuffle", "output", "out.pdf"], files);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(PdfDocument.load(files.get("out.pdf")!).getPages().map(page => page.getMediaBox()[2])).toEqual([101, 201, 102]);
});
