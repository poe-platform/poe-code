import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, decodePdfString, dictGet, tokenizeCos, decodeWinAnsiByte } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

it.each([false, true])("fills the LibreOffice list box with visible options and the new highlight (retained=%s)", async retained => {
  const input = readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-resource-from-dr.pdf", import.meta.url));
  const data = new TextEncoder().encode("list1=eight"), args = ["in.pdf", "fill_form", "data", "output", "out.pdf"];
  let bytes: Uint8Array;
  if (retained) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data", data);
    const carrier = createCommandArguments(args); let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
    expect(result.exitCode, stderr).toBe(0); expect(stderr).toBe(""); bytes = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(new Uint8Array(input)); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } else {
    const files = new Map([["in.pdf", input], ["data", data]]), result = await runPdftkCli(args, files);
    expect(result.exitCode, result.stderr).toBe(0); bytes = files.get("out.pdf")!;
  }
  const output = PdfDocument.load(bytes), form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
  const widget = output.cos.resolveArray(dictGet(form, "Fields"))!.items.map(item => output.cos.resolveDict(item)!).find(field => {
    const name = dictGet(field, "T"); return name?.kind === "string" && decodePdfString(name) === "list1";
  })!;
  const value = dictGet(widget, "V"); expect(value?.kind === "string" && decodePdfString(value)).toBe("eight");
  expect(output.cos.resolveArray(dictGet(widget, "Opt"))!.items).toHaveLength(12);
  const indices = output.cos.resolveArray(dictGet(widget, "I"))!.items;
  expect(indices.map(item => item.kind === "number" ? item.value : undefined)).toEqual([7]);
  const normal = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(widget, "AP"))!, "N")); expect(normal?.kind).toBe("stream"); if (normal?.kind !== "stream") return;
  const content = output.cos.decodeStream(normal), tokens = tokenizeCos(content);
  expect(tokens.filter(token => token.kind === "string" || token.kind === "hex-string").map(token => Array.from(token.bytes, decodeWinAnsiByte).join(""))).toEqual(["seven", "eight", "9", "10÷", "11", "12"]);
  const paint = new TextDecoder().decode(content);
  expect(paint).toContain("re W n"); expect(paint.split("0.75 g").length - 1).toBe(1);
});
