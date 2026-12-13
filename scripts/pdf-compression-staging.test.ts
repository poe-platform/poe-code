import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { PdfDocument, cosDict, cosName, cosStream, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trackAnonymousFiles } from "../packages/pdf-ast/testing/fuse.js";

// Exercise the current producer through QPDF without advancing its published dependency pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");

it.each([0, 1, 3].flatMap(blocks => [false, true].map(valid => ({ blocks, valid }))))
  ("QPDF checks all Flate blocks: stored=$blocks valid=$valid", async ({ blocks, valid }) => {
    const compressed = Uint8Array.of(120, 156,
      ...Array.from({ length: blocks }, () => [0, 0, 0, 255, 255]).flat(),
      ...(valid ? [1, 4, 0, 251, 255, 113, 10, 81, 10, 2, 126, 0, 215] : [3, 2, 0, 0, 0, 0, 1]));
    const document = PdfDocument.create();
    const page = document.addPage();
    const content = document.cos.allocateObject(cosStream(compressed, { dict: cosDict({ Filter: cosName("FlateDecode") }) }));
    dictSet(page.dict, "Contents", content);
    const input = document.save(), original = input.slice();
    const args = ["--check", "/input.pdf"];
    const files = new Map([["/input.pdf", input]]);
    const results = [runQpdfCliSync(args, files), await runQpdfCli(args, files)];
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.pdf", input);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      results.push({ ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() });
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(original);
    } finally { await fs.destroy(); }
    for (const result of results) {
      expect(result.exitCode, result.stderr).toBe(valid ? 0 : 2);
      if (valid) expect(result.stderr).toBe("");
      else {
        expect(result.stderr).toContain(`object ${content.objectNumber}`);
        expect(result.stderr).toContain("invalid distance too far back");
        expect(result.stdout).not.toContain("No syntax or stream encoding errors");
      }
    }
    expect(input).toEqual(original);
    expect([...files.keys()]).toEqual(["/input.pdf"]);
  });

it.each([16, 32].flatMap(count => ["default", "compress"].map(mode => ({ count, mode }))))
  ("QPDF $mode compresses $count tiny page streams without per-stream storage roundtrips", async ({ count, mode }) => {
    const document = PdfDocument.create();
    document.setTitle("Tiny compressed streams");
    const payloads = Array.from({ length: count }, (_, index) => new TextEncoder().encode(`q 0.5 g ${index} 10 20 30 re f Q\n`));
    for (const bytes of payloads) {
      const page = document.addPage([100, 100]);
      dictSet(page.dict, "Contents", document.cos.allocateObject(cosStream(bytes, { compress: false })));
    }
    const input = document.save(), fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
    await writeFuseFile(fs, "/input.pdf", input);
    const created = vi.spyOn(fs, "createAnonymous"), reads = vi.spyOn(fs, "read"), writes = vi.spyOn(fs, "write"), attributes = vi.spyOn(fs, "getattr");
    try {
      const result = await createQpdfCommand().execute({ command: "qpdf",
        args: ["input.pdf", ...(mode === "compress" ? ["--stream-data=compress"] : []), "output.pdf"],
        cwd: "/", env: { TMPDIR: "/" }, fs, signal: new AbortController().signal,
        stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write() { throw new Error("Unexpected stdout"); } },
        stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
      });
      expect(result.exitCode).toBe(0);
      expect(created.mock.calls.length).toBeLessThanOrEqual(2);
      expect(reads.mock.calls.length).toBeLessThanOrEqual(4);
      expect(writes.mock.calls.length).toBeLessThanOrEqual(2);
      expect(attributes.mock.calls.length).toBeLessThanOrEqual(16);
      expect(live.size).toBe(0);
      const output = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
      expect(output.getPageCount()).toBe(count);
      expect(output.getMetadata().title).toBe("Tiny compressed streams");
      for (const [index, page] of output.getPages().entries()) {
        const stream = output.cos.resolve(dictGet(page.dict, "Contents"));
        expect(stream?.kind).toBe("stream");
        if (stream?.kind !== "stream") throw new Error("Missing page content stream");
        expect(dictGet(stream.dict, "Filter")).toMatchObject({ kind: "name", decoded: "FlateDecode" });
        expect(output.cos.decodeStream(stream)).toEqual(payloads[index]);
      }
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    } finally { await fs.destroy(); }
  });
