import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, decodePng, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained"] as const) {
  it.each([false, true, "pdfjs"] as const)(`${mode} extracts only invoked ExtGState soft-mask images (invoked=%s)`, async invoked => {
    const doc = PdfDocument.create();
    const page = doc.addPage();
    const image = doc.cos.allocateObject(cosStream(new Uint8Array([32, 192]), { dict: cosDict({
      Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(1),
      ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(8),
    }) }));
    const states = cosDict();
    const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode("/I Do /GS gs"), { dict: cosDict({
      Subtype: cosName("Form"), Matrix: cosArray([2, 0, 0, 3, 0, 0].map(n => cosNumber(n))),
      Resources: cosDict({ XObject: cosDict({ I: image }), ExtGState: states }),
    }) }));
    dictSet(states, "GS", doc.cos.allocateObject(cosDict({ SMask: doc.cos.allocateObject(cosDict({ S: cosName("Luminosity"), G: form })) })));
    dictSet(states, "None", cosDict({ SMask: cosName("None") }));
    dictSet(page.getResourcesDict(), "ExtGState", doc.cos.allocateObject(states));
    page.setRawContentStream(invoked ? "q 4 0 0 5 0 0 cm /GS gs Q /GS gs /None gs /Missing gs" : "/None gs /Missing gs");
    const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/${name}`, import.meta.url)));
    const input = invoked === "pdfjs" ? fixture("pdfjs-issue7891.pdf") : doc.save();
    const files = new Map([["in.pdf", input]]);
    for (const argv of [["-list", "in.pdf"], ["-png", "in.pdf", "out"]]) {
      let stdout = "", stderr = "";
      let exitCode: number;
      if (mode === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const args = createCommandArguments(argv);
        ({ exitCode } = await createPdfimagesCommand().execute({
          command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
          stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
        }));
        for (const entry of await readFuseDirectory(fs, "/")) {
          const name = new TextDecoder().decode(entry.name);
          if (name.endsWith(".png")) files.set(name, await readFuseFile(fs, `/${name}`));
        }
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else ({ exitCode, stdout, stderr } = await (mode === "sync" ? runPdfimagesCliSync : runPdfimagesCli)(argv, files));
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      if (argv[0] === "-list") {
        const rows = stdout.trimEnd().split("\n").slice(2).map(row => row.trim().split(/\s+/));
        expect(rows.map(row => [row[1], row[2], row[3], row[4], row[12], row[13]])).toEqual(invoked
          ? invoked === "pdfjs" ? [["0", "image", "676", "436", "200", "200"]] : [["0", "image", "2", "1", "18", "5"], ["1", "image", "2", "1", "72", "24"]] : []);
      }
    }
    expect([...files.keys()].filter(name => name.endsWith(".png"))).toEqual(invoked ? invoked === "pdfjs" ? ["out-000.png"] : ["out-000.png", "out-001.png"] : []);
    if (invoked === "pdfjs") {
      expect(decodePng(files.get("out-000.png")!)).toEqual(decodePng(fixture("pdfjs-issue7891-poppler.png")));
    } else if (invoked) for (const name of ["out-000.png", "out-001.png"]) {
      const bitmap = decodePng(files.get(name)!);
      expect([bitmap.width, bitmap.height, [...bitmap.data]]).toEqual([2, 1, [32, 32, 32, 255, 192, 192, 192, 255]]);
    }
  });
}
