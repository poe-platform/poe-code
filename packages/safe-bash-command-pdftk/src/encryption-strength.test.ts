import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosString, dictGet, dictSet, getPdfEncryptionInfo } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi, afterEach } from "vitest";
import { createPdftkCommand, runPdftkCli } from "./index.js";
import { parsePdftkArgumentsSteps } from "./arguments.js";

async function execute(retained: boolean, args: string[], files: Map<string, Uint8Array>) {
  if (!retained) return runPdftkCli(args, files);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const carrier = createCommandArguments(args);
  let stderr = "";
  let result;
  try {
    result = await createPdftkCommand().execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
  } finally {
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "scratch") files.set(`/${name}`, await readFuseFile(fs, `/${name}`));
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
  return { ...result, stderr };
}

function input() {
  const doc = PdfDocument.create();
  doc.addPage([100, 100]).drawText("Protected", { x: 5, y: 50, size: 10 });
  const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("name"), V: cosString("Ada") }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  return doc.save();
}

afterEach(() => vi.restoreAllMocks());

// Recorded with pdftk-java 3.3.3 and qpdf 11.9.0; the final strength flag wins.
const modes = [
  { flags: ["encrypt_40bit"], revision: 2, version: 1, bits: 40 },
  { flags: ["encrypt_128bit"], revision: 3, version: 2, bits: 128 },
  // PDFtk-java 3.3.3, independently inspected with QPDF 12.4.3.
  { flags: ["encrypt_aes128"], revision: 4, version: 4, bits: 128 },
  { flags: ["encrypt_40bit", "encrypt_40bit"], revision: 2, version: 1, bits: 40 },
  { flags: ["encrypt_128bit", "encrypt_128bit"], revision: 3, version: 2, bits: 128 },
  { flags: ["encrypt_40bit", "encrypt_128bit"], revision: 3, version: 2, bits: 128 },
  { flags: ["encrypt_128bit", "encrypt_40bit"], revision: 2, version: 1, bits: 40 },
  { flags: [], revision: 3, version: 2, bits: 128 },
];
// PDF Labs documents 128-bit encryption by default and empty omitted passwords.
// https://www.pdflabs.com/docs/pdftk-man-page/#dest-output-enc-strength
// https://www.pdflabs.com/docs/pdftk-man-page/#dest-output-enc-owner-pw
for (const flags of [["encrypt_128bit"], ["user_pw", "reader"], ["owner_pw", "owner"]]) {
  it(`defaults omitted passwords to empty: ${flags.join(" ")}`, () => {
    const work = parsePdftkArgumentsSteps(["/in.pdf", "output", "/out.pdf", ...flags]);
    let step = work.next();
    while (!step.done) step = work.next();
    expect(step.value.options?.encryption).toMatchObject({
      userPassword: flags[0] === "user_pw" ? "reader" : "",
      ownerPassword: flags[0] === "owner_pw" ? "owner" : "",
      revision: 3,
    });
  });
}
for (const retained of [false, true]) {
  for (const { flags, revision, version, bits } of modes) {
    it(`writes ${flags.join(" ") || "default encryption"} (retained: ${retained})`, async () => {
      const bytes = input(), original = bytes.slice(), files = new Map([["/in.pdf", bytes]]);
      const result = await execute(retained, ["/in.pdf", "output", "/out.pdf", "user_pw", "reader", "owner_pw", "owner", ...flags, "allow", "Printing"], files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      expect(files.get("/in.pdf")).toEqual(original);
      for (const password of ["reader", "owner"]) {
        const decoded = PdfDocument.load(files.get("/out.pdf")!, { password });
        const dictionary = decoded.cos.resolveDict(decoded.cos.encryptRef)!;
        expect(dictGet(dictionary, "R")).toMatchObject({ value: revision });
        expect(dictGet(dictionary, "V")).toMatchObject({ value: version });
        expect(dictGet(dictionary, "Length") ?? { value: 40 }).toMatchObject({ value: bits });
        expect(decoded.cos.encryption!.fileKey.length * 8).toBe(bits);
        expect(getPdfEncryptionInfo(decoded.cos.encryption!)).toMatchObject({
          streamMethod: revision === 4 ? "AESv2" : "RC4",
          stringMethod: revision === 4 ? "AESv2" : "RC4",
          fileMethod: revision === 4 ? "AESv2" : "RC4",
        });
        expect(getPdfEncryptionInfo(decoded.cos.encryption!).permissionsMask).toBe(revision === 2 ? -60 : -1852);
        expect(decoded.extractText()).toContain("Protected");
        expect(decoded.getFormFields()).toEqual(PdfDocument.load(original).getFormFields());
      }
      expect(() => PdfDocument.load(files.get("/out.pdf")!, { password: "wrong" })).toThrow();
    });
  }
  for (const mode of ["encrypt_40bit", "encrypt_128bit", "encrypt_aes128"]) {
    it(`encrypts burst pages for ${mode} (retained: ${retained})`, async () => {
      const files = new Map([["/in.pdf", input()]]);
      expect(await execute(retained, ["/in.pdf", "burst", "output", "/page_%04d.pdf", mode, "user_pw", "reader"], files)).toMatchObject({ exitCode: 0 });
      expect(PdfDocument.load(files.get("/page_0001.pdf")!, { password: "reader" }).cos.encryption?.revision).toBe(mode === "encrypt_40bit" ? 2 : mode === "encrypt_aes128" ? 4 : 3);
    });
    it(`encrypts without passwords for ${mode} (retained: ${retained})`, async () => {
      const bytes = input(), files = new Map([["/in.pdf", bytes]]);
      expect(await execute(retained, ["/in.pdf", "output", "/out.pdf", mode], files)).toMatchObject({ exitCode: 0 });
      const decoded = PdfDocument.load(files.get("/out.pdf")!);
      expect(decoded.cos.encryption?.revision).toBe(mode === "encrypt_40bit" ? 2 : mode === "encrypt_aes128" ? 4 : 3);
      expect(getPdfEncryptionInfo(decoded.cos.encryption!).ownerPasswordMatched).toBe(true);
      expect(decoded.extractText()).toContain("Protected");
      expect(files.get("/in.pdf")).toEqual(bytes);
    });
    it(`preserves appearance and attachments for ${mode} (retained: ${retained})`, async () => {
      const files = new Map([["/in.pdf", input()], ["/note.txt", new TextEncoder().encode("Attachment payload")]]);
      await runPdftkCli(["/in.pdf", "attach_files", "/note.txt", "output", "/attached.pdf"], files);
      const original = PdfDocument.load(files.get("/attached.pdf")!);
      expect(await execute(retained, ["/attached.pdf", "output", "/out.pdf", mode, "user_pw", "reader", "owner_pw", "owner"], files)).toMatchObject({ exitCode: 0 });
      const decoded = PdfDocument.load(files.get("/out.pdf")!, { password: "reader" });
      expect(decoded.renderPageToPng(0)).toEqual(original.renderPageToPng(0));
      expect(await runPdftkCli(["/out.pdf", "input_pw", "owner", "unpack_files", "output", "/unpacked"], files)).toMatchObject({ exitCode: 0 });
      expect(files.get("/unpacked/note.txt")).toEqual(files.get("/note.txt"));
    });
    it(`leaves an existing output intact when ${mode} encryption fails (retained: ${retained})`, async () => {
      const bytes = input(), sentinel = new TextEncoder().encode("existing output"), files = new Map([["/in.pdf", bytes], ["/out.pdf", sentinel]]);
      vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(() => { throw new Error("Entropy unavailable"); });
      try {
        const result = await execute(retained, ["/in.pdf", "output", "/out.pdf", mode, "owner_pw", "owner"], files);
        expect(result.exitCode).not.toBe(0);
      } catch (error) { expect(String(error)).toContain("Entropy unavailable"); }
      expect(files.get("/out.pdf")).toEqual(sentinel);
      expect(files.get("/in.pdf")).toEqual(bytes);
    });
    for (const [grant, r2, r3] of [["", -64, -3904], ["DegradedPrinting", -60, -3900], ["ModifyContents", -56, -2872], ["Assembly", -64, -2880], ["ModifyAnnotations", -32, -3616], ["FillIn", -64, -3648], ["CopyContents", -48, -3376], ["ScreenReaders", -64, -3392], ["AllFeatures", -4, -4]] as const) {
      it(`matches native ${mode} permission ${grant || "none"} (retained: ${retained})`, async () => {
        const files = new Map([["/in.pdf", input()]]);
        expect(await execute(retained, ["/in.pdf", "output", "/out.pdf", mode, "owner_pw", "owner", ...(grant ? ["allow", grant] : [])], files)).toMatchObject({ exitCode: 0 });
        const decoded = PdfDocument.load(files.get("/out.pdf")!);
        expect(getPdfEncryptionInfo(decoded.cos.encryption!).permissionsMask).toBe(mode === "encrypt_40bit" ? r2 : r3);
      });
    }
  }
}
