import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { parsePdftkArgumentsSteps } from "./arguments.js";
import { createPdftkCommand, runPdftkCliSync } from "./index.js";

// PDFtk's input_pw contract: positional passwords follow the input-file order;
// handle=password associates a password with that handle instead.
it.each([
  { passwords: ["first-password", "second-password"], expected: ["first-password", "second-password"] },
  { passwords: ["first-password"], expected: ["first-password", ""] },
  { passwords: ["B=second-password", "A=first-password"], expected: ["first-password", "second-password"] },
])("pairs input passwords: $passwords", ({ passwords, expected }) => {
  const steps = parsePdftkArgumentsSteps(["A=a.pdf", "B=b.pdf", "input_pw", ...passwords, "cat", "output", "out.pdf"]);
  let result = steps.next();
  while (!result.done) result = steps.next();
  expect(result.value.options?.inputs.map(input => input.password)).toEqual(expected);
});

for (const retained of [false, true]) {
  it.each(["positional", "handles", "wrong"])(`assembles encrypted inputs with %s passwords (retained=${retained})`, async mode => {
    const documents = ["First", "Second"].map((text, index) => {
      const doc = PdfDocument.create();
      doc.addPage([100 + index, 100]).drawText(text, { x: 5, y: 50, size: 10 });
      return doc.save({ encrypt: { userPassword: `${text.toLowerCase()}-password`, ownerPassword: `${text}-owner`, revision: 2 } });
    });
    const sentinel = new TextEncoder().encode("KEEP");
    const files = new Map([["a.pdf", documents[0]!], ["b.pdf", documents[1]!], ["out.pdf", sentinel]]);
    const passwords = mode === "handles" ? ["B=second-password", "A=first-password"] : ["first-password", mode === "wrong" ? "wrong-password" : "second-password"];
    const args = ["A=a.pdf", "B=b.pdf", "input_pw", ...passwords, "cat", "output", "out.pdf"];
    let exitCode: number, stderr = "", stdout = "";
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
        const carrier = createCommandArguments(args);
        ({ exitCode } = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }));
        for (const path of files.keys()) files.set(path, await readFuseFile(fs, `/${path}`));
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } finally { await fs.destroy(); }
    } else {
      ({ exitCode, stderr, stdout } = runPdftkCliSync(args, files));
    }
    expect(stdout).toBe("");
    expect(files.get("a.pdf")).toEqual(documents[0]);
    expect(files.get("b.pdf")).toEqual(documents[1]);
    if (mode === "wrong") {
      expect(exitCode).toBe(1);
      expect(stderr).not.toBe("");
      expect(files.get("out.pdf")).toEqual(sentinel);
    } else {
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const output = PdfDocument.load(files.get("out.pdf")!);
      expect(output.getPageCount()).toBe(2);
      expect(output.extractText()).toContain("First");
      expect(output.extractText()).toContain("Second");
    }
  });
}
