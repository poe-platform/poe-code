import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng, PdfDocument, renderDisplayListToPng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

test("preserves color alpha through PNG stdout and PDF file output", async () => {
  const source = '<svg width="12" height="4"><rect width="4" height="4" fill="transparent"/><rect x="4" width="4" height="4" fill="#ff000080"/><rect x="8" width="4" height="4" fill="red"/></svg>';
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
  for (const format of ["png", "pdf"]) {
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const args = format === "png" ? [] : ["-f", "pdf", "-o", "/output.pdf", "/input.svg"];
    const result = await createRsvgConvertCommand().execute({
      command: "rsvg-convert", args: createCommandArguments(args).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    if (format === "pdf") expect(chunks).toEqual([]);
    const image = decodePng(format === "png" ? Buffer.concat(chunks) : renderDisplayListToPng(
      PdfDocument.load(await readFuseFile(fs, "/output.pdf")).getPage(0).evaluateDisplayList(),
      { scale: 4 / 3, transparent: true }
    ));
    expect([...image.data.slice(0, 4)]).toEqual([0, 0, 0, 0]);
    expect([...image.data.slice(4 * 4, 5 * 4)]).toEqual([255, 0, 0, 128]);
    expect([...image.data.slice(8 * 4, 9 * 4)]).toEqual([255, 0, 0, 255]);
  }
  expect(new TextDecoder().decode(await readFuseFile(fs, "/input.svg"))).toBe(source);
});
