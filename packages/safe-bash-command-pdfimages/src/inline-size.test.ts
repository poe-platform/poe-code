import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli } from "./index.js";

it.each([
  ["direct", "/AHx", ""],
  ["retained", "/AHx", ""],
  ["direct", "[/ASCIIHexDecode]", " \n\t"],
  ["retained", "[/ASCIIHexDecode]", " \n\t"],
])("lists encoded inline image sizes through %s with %s", async (mode, filter, padding) => {
  const doc = PdfDocument.create();
  for (const content of [
    `q 80 0 0 40 10 30 cm BI /W 4 /H 2 /CS /RGB /BPC 8 /F ${filter} ID ff0000 00ff00 0000ff ffffff 000000 808080 ffff00 00ffff${padding}> EI Q`,
    "q 80 0 0 40 10 30 cm BI /W 8 /H 2 /CS /G /BPC 8 ID 0123456789ABCDEF EI Q",
    "q 72 0 0 72 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 /F /ASCIIHexDecode ID f> EI Q",
    "q 72 0 0 72 0 0 cm BI /W 3 /H 3 /CS /G /BPC 1 /F /AHx ID ff00ff> EI Q",
  ]) {
    const page = doc.addPage([100, 100]);
    dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(content), { compress: false })));
  }
  const input = doc.save();
  const argv = ["-list", "in.pdf"];
  let stdout = "", stderr = "", exitCode: number;
  if (mode === "direct") {
    ({ stdout, stderr, exitCode } = await runPdfimagesCli(argv, new Map([["in.pdf", input]])));
  } else {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/in.pdf", input);
    const args = createCommandArguments(argv);
    ({ exitCode } = await createPdfimagesCommand().execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    }));
  }
  expect(exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(stdout.trimEnd().split("\n").slice(2)).toEqual([
    "   1     0 image       4     2  rgb     3   8  image  no   [inline]       4     4   55B 229%",
    "   2     1 image       8     2  gray    1   8  image  no   [inline]       7     4   16B 100%",
    "   3     2 image       1     1  gray    1   8  image  no   [inline]       1     1    2B 200%",
    "   4     3 image       3     3  gray    1   1  image  no   [inline]       3     3    6B 600%",
  ]);
});
