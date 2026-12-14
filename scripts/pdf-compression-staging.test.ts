import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { PdfDocument, PdfMemoryBudget, cosDict, cosName, cosStream, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";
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

// qpdf 12.4.2 emitted this Form with /Filter /FlateDecode and /Length 0.
// Native --check, --qdf and externalization succeed; its decoded Form is empty.
const emptyFormPdf = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/fixtures/qpdf-empty-flate-form.pdf", import.meta.url)));
const emptyFormOperations = [
  ["--check"], ["--qdf", "/output.pdf"],
  ["--externalize-inline-images", "--ii-min-bytes=0", "/output.pdf"],
];

it.each(["sync", "async", "retained"])("QPDF accepts native empty Flate Forms through %s", async backend => {
  for (const variant of ["native", "unfiltered", "zlib"]) {
    let input = emptyFormPdf;
    if (variant !== "native") {
      const document = PdfDocument.load(emptyFormPdf), form = document.cos.getObject(5);
      if (form?.kind !== "stream") throw new Error("Missing fixture Form");
      document.cos.setObject(5, cosStream(new Uint8Array(), { dict: cosDict(form.dict.entries.filter(entry => entry.key.decoded !== "Filter" && entry.key.decoded !== "Length")), compress: variant === "zlib" }));
      input = document.save();
    }
    for (const operation of emptyFormOperations) {
      const args = ["/input.pdf", ...operation], seed = new TextEncoder().encode("KEEP");
      let output: Uint8Array;
      if (backend === "retained") {
        const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
        const live = trackAnonymousFiles(fs), errors: Uint8Array[] = [];
        try {
          await writeFuseFile(fs, "/input.pdf", input);
          await writeFuseFile(fs, "/output.pdf", seed);
          const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: {}, fs, memoryBudget,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
          expect(result.exitCode, Buffer.concat(errors).toString()).toBe(0);
          expect(Buffer.concat(errors).toString()).toBe("");
          expect(memoryBudget.liveBytes).toBe(0);
          expect(live.size).toBe(0);
          expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
          output = await readFuseFile(fs, "/output.pdf");
        } finally { await fs.destroy(); }
      } else {
        const files = new Map([["/input.pdf", input], ["/output.pdf", seed]]);
        const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(files.get("/input.pdf")).toEqual(input);
        output = files.get("/output.pdf")!;
      }
      if (operation[0] === "--check") { expect(output).toEqual(seed); continue; }
      const rewritten = PdfDocument.load(output);
      expect(rewritten.getPageCount()).toBe(1);
      const resources = rewritten.getPage(0).getResourcesDict();
      const xobjects = rewritten.cos.resolveDict(dictGet(resources, "XObject"))!;
      const form = rewritten.cos.resolve(xobjects.entries[0]!.value);
      if (form?.kind !== "stream") throw new Error("Missing rewritten Form");
      expect(rewritten.cos.decodeStream(form)).toHaveLength(0);
    }
  }
});

it.each([0, 2048])("QPDF empty Form rewrites preserve output at memory limit %i", async maxMemoryBytes => {
  for (const operation of emptyFormOperations.slice(1)) {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    const live = trackAnonymousFiles(fs), seed = new TextEncoder().encode("KEEP");
    try {
      await writeFuseFile(fs, "/input.pdf", emptyFormPdf);
      await writeFuseFile(fs, "/output.pdf", seed);
      await expect(createQpdfCommand({ limits: { maxMemoryBytes } }).execute({ command: "qpdf",
        args: ["/input.pdf", ...operation], cwd: "/", env: {}, fs, memoryBudget,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} } })).rejects.toMatchObject({ code: "E_LIMIT" });
      expect(await readFuseFile(fs, "/output.pdf")).toEqual(seed);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(live.size).toBe(0);
    } finally { await fs.destroy(); }
  }
});

it.each(["sync", "async", "retained"])("QPDF keeps invalid nonempty Forms atomic through %s", async backend => {
  const document = PdfDocument.load(emptyFormPdf), form = document.cos.getObject(5);
  if (form?.kind !== "stream") throw new Error("Missing fixture Form");
  document.cos.setObject(5, cosStream(Uint8Array.of(255, 255, 255), { dict: form.dict }));
  const input = document.save(), seed = new TextEncoder().encode("KEEP");
  for (const operation of emptyFormOperations) {
    const args = ["/input.pdf", ...operation];
    const files = new Map([["/input.pdf", input], ["/output.pdf", seed]]);
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
    const live = trackAnonymousFiles(fs), errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/input.pdf", input);
      await writeFuseFile(fs, "/output.pdf", seed);
      const result = await (async () => {
        try {
          return backend === "retained" ? await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: {}, fs, memoryBudget,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } })
            : await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        } catch (error) {
          expect(operation[0]).toBe("--externalize-inline-images");
          expect(error).toMatchObject({ code: "E_CAPABILITY", message: "Invalid FlateDecode compressed stream" });
          return undefined;
        }
      })();
      if (result) {
        expect(operation[0]).not.toBe("--externalize-inline-images");
        expect(result.exitCode).toBe(2);
        expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toContain("Invalid FlateDecode");
      }
      expect(files.get("/output.pdf")).toEqual(seed);
      expect(await readFuseFile(fs, "/output.pdf")).toEqual(seed);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(live.size).toBe(0);
    } finally { await fs.destroy(); }
  }
});
