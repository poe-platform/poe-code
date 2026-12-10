import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, runPdftohtmlCli, runPdftohtmlCliSync } from "safe-bash-command-pdftotext";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

function fixture(need: boolean, appearance: string, choice: boolean) {
  const doc = PdfDocument.create(), page = doc.addPage([100, 40]);
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") });
  const resources = cosDict({ Font: cosDict({ F: font }) });
  const parent = doc.cos.allocateObject(cosDict({ FT: cosName(choice ? "Ch" : "Tx"), V: cosString("abc"),
    ...(choice ? { Opt: cosArray([cosString("abc")]), Ff: cosNumber(131072) } : {}) }));
  const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), Parent: parent,
    Rect: cosArray([0, 0, 100, 40].map(n => cosNumber(n))), AP: cosDict({ N: doc.cos.allocateObject(cosStream(cosDict({
      BBox: cosArray([0, 0, 100, 40].map(n => cosNumber(n))), Resources: resources
    }), new TextEncoder().encode(appearance))) }) }));
  dictSet(page.pageDict, "Annots", cosArray([widget]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", doc.cos.allocateObject(cosDict({
    Fields: cosArray([parent]), NeedAppearances: doc.cos.allocateObject(cosBool(need)),
    DA: cosString("/F 12 Tf 0 g"), DR: resources
  })));
  return doc.save();
}

for (const route of ["command", "async", "sync"] as const)
  for (const choice of [false, true])
    it(`honors stale appearances across PDF readers (${route}, choice=${choice})`, async () => {
      for (const { need, appearance, expected, hide } of [
        { need: true, appearance: "", expected: "abc", hide: false },
        { need: false, appearance: "", expected: "", hide: false },
        { need: false, appearance: "BT /F 12 Tf 2 10 Td (current) Tj ET", expected: "current", hide: false },
        { need: true, appearance: "BT /F 12 Tf 2 10 Td (stale) Tj ET", expected: "abc", hide: false },
        { need: true, appearance: "", expected: "", hide: true }
      ]) {
        const input = fixture(need, appearance, choice), original = input.slice();
        for (const format of ["raster", "text", "html"] as const) {
          if (route === "sync" && format === "text" || hide && format !== "raster") continue;
          const files = new Map([["/input.pdf", input]]);
          const args = format === "raster" ? [...(hide ? ["-hide-annotations"] : []), "-png", "-r", "72", "/input.pdf", "/out"]
            : format === "text" ? ["/input.pdf", "-"] : ["-c", "-s", "-noframes", "/input.pdf", "/out.html"];
          let output = "";
          let read = async (name: string) => files.get(name)!;
          if (route === "command") {
            const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
            const command = format === "raster" ? createPdftoppmCommand() : format === "text" ? createPdftotextCommand() : createPdftohtmlCommand();
            const carrier = createCommandArguments(args); let stderr = "";
            const result = await command.execute({ command: command.name, args: carrier.args, argumentValues: carrier,
              cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal,
              stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            expect(result.exitCode, stderr).toBe(0); expect(stderr).toBe("");
            read = name => readFuseFile(fs, name);
          } else if (format === "text") {
            const result = await runPdftotextCli(args, files); expect(result.exitCode, result.stderr).toBe(0); output = result.output;
          } else {
            const run = format === "raster" ? route === "sync" ? runPdftoppmCliSync : runPdftoppmCli
              : route === "sync" ? runPdftohtmlCliSync : runPdftohtmlCli;
            const result = await run(args, files); expect(result.exitCode, result.stderr).toBe(0);
          }
          if (format === "raster") expect(decodePng(await read("/out-1.png")).data.some(v => v !== 255)).toBe(!!expected);
          else {
            if (format === "html") {
              output = new TextDecoder().decode(await read("/out.html"));
              expect(decodePng(await read("/out001.png")).data.every(v => v === 255)).toBe(true);
            }
            for (const text of ["abc", "current", "stale"]) expect(output.split(text).length - 1, `${format}: ${text}`).toBe(text === expected ? 1 : 0);
          }
          expect(await read("/input.pdf")).toEqual(original);
        }
      }
    });
