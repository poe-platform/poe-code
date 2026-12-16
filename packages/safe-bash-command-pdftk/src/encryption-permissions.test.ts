import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, getPdfEncryptionInfo } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

const cases = [
  { name: "owner password without allow", flags: ["owner_pw", "owner"], password: "", mask: -3904 },
  { name: "both passwords without allow", flags: ["owner_pw", "owner", "user_pw", "reader"], password: "reader", mask: -3904 },
  { name: "user password without allow", flags: ["user_pw", "reader"], password: "reader", mask: -3904 },
  { name: "explicit printing", flags: ["owner_pw", "owner", "allow", "Printing"], password: "", mask: -1852 },
  { name: "copying also allows accessibility", flags: ["owner_pw", "owner", "allow", "CopyContents"], password: "", mask: -3376 },
  { name: "all features", flags: ["owner_pw", "owner", "allow", "AllFeatures"], password: "", mask: -4 },
];

for (const path of ["buffered", "retained"]) {
  for (const { name, flags, password, mask } of cases) {
    it(`${path}: writes pdftk permissions for ${name}`, async () => {
      const document = PdfDocument.create();
      document.addPage().drawText("Protected content", { x: 10, y: 20 });
      const input = document.save();
      const args = ["/in.pdf", "output", "/out.pdf", ...flags];
      let output: Uint8Array;
      if (path === "buffered") {
        const files = new Map([["/in.pdf", input]]);
        const result = await runPdftkCli(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        output = files.get("/out.pdf")!;
      } else {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args);
        let errors = "";
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode).toBe(0);
        expect(errors).toBe("");
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      }
      const decoded = PdfDocument.load(output, { password });
      expect(decoded.extractText()).toContain("Protected content");
      expect(decoded.cos.encryption).toBeDefined();
      expect(getPdfEncryptionInfo(decoded.cos.encryption!).permissionsMask).toBe(mask);
    });
  }
}
