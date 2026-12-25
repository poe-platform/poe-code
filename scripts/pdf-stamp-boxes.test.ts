import { readFileSync } from "node:fs";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, renderPdfPageToBitmap, PdfMemoryBudget, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, dictDelete, dictGet, dictSet, serializeCosDocument } from "../packages/pdf-ast/src/index.js";

// Exercise the current producer before advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");

const cases = [
  { name: "source media clip", sourceBox: [0, 0, 100, 80], matrix: "1 0 0 1 100 60" },
  { name: "source crop clip", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], matrix: "1 0 0 1 100 60" },
  { name: "source trim clip", sourceBox: [0, 0, 100, 80], sourceTrim: [10, 10, 70, 50], matrix: "1 0 0 1 110 70" },
  { name: "source trim before crop", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], sourceTrim: [10, 10, 70, 50], matrix: "1 0 0 1 110 70" },
  { name: "source inherited crop", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], sourceInherited: true, matrix: "1 0 0 1 100 60" },
  { name: "source indirect trim", sourceBox: [0, 0, 100, 80], sourceTrim: [10, 10, 70, 50], sourceIndirect: true, matrix: "1 0 0 1 110 70" },
  { name: "source translated rotated clip", sourceBox: [30, 40, 130, 120], sourceRotation: 90, matrix: "0 -1 1 0 70 180" },
  { name: "source rotated inherited crop", sourceBox: [30, 40, 130, 120], sourceCrop: [50, 60, 110, 100], sourceRotation: 90, sourceInherited: true, sourceUnit: 2, matrix: "0 -2 2 0 -10 260" },
  { name: "source explicit media clip", sourceBox: [0, 0, 100, 80], sourceClip: "0 0 100 80 re W n", matrix: "1 0 0 1 100 60" },
  { name: "source explicit crop clip", sourceBox: [0, 0, 100, 80], sourceCrop: [20, 20, 80, 60], sourceClip: "20 20 60 40 re W n", matrix: "1 0 0 1 100 60" },
  { name: "media fallback", matrix: "1 0 0 1 0 0" },
  { name: "crop fallback", crop: [60, 40, 240, 160], matrix: "0.6 0 0 0.6 60 40" },
  { name: "explicit trim", trim: [60, 40, 240, 160], matrix: "0.6 0 0 0.6 60 40" },
  { name: "trim before crop", crop: [30, 20, 270, 180], trim: [60, 40, 240, 160], matrix: "0.6 0 0 0.6 60 40" },
  { name: "inherited crop", crop: [60, 40, 240, 160], inherited: true, matrix: "0.6 0 0 0.6 60 40" },
  { name: "explicit trim with inherited crop", crop: [30, 20, 270, 180], trim: [60, 40, 240, 160], inherited: true, matrix: "0.6 0 0 0.6 60 40" },
  { name: "indirect trim", trim: [60, 40, 240, 160], indirect: true, matrix: "0.6 0 0 0.6 60 40" },
  { name: "rotated crop", crop: [60, 40, 240, 160], rotation: 90, matrix: "0 0.4 -0.4 0 190 40" },
  { name: "physical size within crop", crop: [60, 40, 240, 160], unit: 3, matrix: "0.333333 0 0 0.333333 100 66.666667" },
  { name: "shrink within crop with unequal units", crop: [60, 40, 240, 160], sourceUnit: 2, matrix: "0.6 0 0 0.6 60 40" },
  { name: "offset stamp and crop", crop: [60, 40, 240, 160], sourceBox: [30, 20, 330, 220], matrix: "0.6 0 0 0.6 42 28" },
  { name: "do not enlarge", crop: [60, 40, 240, 160], sourceBox: [0, 0, 60, 40], matrix: "1 0 0 1 120 80" },
];

for (const fixture of cases) for (const mode of ["overlay", "underlay"]) for (const retained of [false, true]) for (const grouped of [false, true]) {
  it(`${mode}: ${fixture.name} (${retained ? "retained" : "buffered"}, group=${grouped})`, async () => {
    const base = PdfDocument.create(), stamp = PdfDocument.create();
    const page = base.addPage([300, 200]), other = stamp.addPage([300, 200]);
    if (grouped) dictSet(other.dict, "Group", cosDict({ S: cosName("Transparency"), I: cosBool(true), CS: cosName("DeviceRGB") }));
    const parent = base.cos.resolveDict(dictGet(page.dict, "Parent"))!;
    for (const [key, value] of [["CropBox", fixture.crop], ["TrimBox", fixture.trim]] as const) if (value) {
      const box = cosArray(value.map(n => cosNumber(n)));
      dictSet(fixture.inherited && key === "CropBox" ? parent : page.dict, key, fixture.indirect ? base.cos.allocateObject(box) : box);
    }
    if (fixture.inherited) {
      dictSet(parent, "MediaBox", dictGet(page.dict, "MediaBox")!);
      dictDelete(page.dict, "MediaBox");
    }
    if (fixture.rotation) dictSet(page.dict, "Rotate", cosNumber(fixture.rotation));
    if (fixture.unit) dictSet(page.dict, "UserUnit", cosNumber(fixture.unit));
    if (fixture.sourceUnit) dictSet(other.dict, "UserUnit", cosNumber(fixture.sourceUnit));
    if (fixture.sourceBox) dictSet(other.dict, "MediaBox", cosArray(fixture.sourceBox.map(n => cosNumber(n))));
    const sourceParent = stamp.cos.resolveDict(dictGet(other.dict, "Parent"))!;
    for (const [key, value] of [["CropBox", fixture.sourceCrop], ["TrimBox", fixture.sourceTrim]] as const) if (value) {
      const box = cosArray(value.map(n => cosNumber(n)));
      dictSet(fixture.sourceInherited && key === "CropBox" ? sourceParent : other.dict, key,
        fixture.sourceIndirect ? stamp.cos.allocateObject(box) : box);
    }
    if (fixture.sourceRotation) dictSet(fixture.sourceInherited ? sourceParent : other.dict, "Rotate", cosNumber(fixture.sourceRotation));
    if (fixture.sourceInherited) {
      dictSet(sourceParent, "MediaBox", dictGet(other.dict, "MediaBox")!);
      dictDelete(other.dict, "MediaBox");
    }
    const targetContent = "0 0 0 rg 140 90 20 20 re f";
    const sourceContent = `q ${fixture.sourceClip ?? ""} 1 0 0 rg -30 -20 390 280 re f 0 1 0 rg 0 0 100 80 re f 0 0 0 rg 10 10 5 5 re f Q`;
    page.setRawContentStream(new TextEncoder().encode(targetContent));
    other.setRawContentStream(new TextEncoder().encode(sourceContent));
    // Serialize the existing tree so inherited boxes remain inherited on input.
    const input = serializeCosDocument({ objects: [...base.cos.objects.values()], rootRef: base.cos.rootRef });
    const source = serializeCosDocument({ objects: [...stamp.cos.objects.values()], rootRef: stamp.cos.rootRef }), args = ["in.pdf", `--${mode}`, "stamp.pdf", "--", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", source);
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
        });
        expect(result.exitCode).toBe(0); output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        expect(await readFuseFile(fs, "/stamp.pdf")).toEqual(source);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input], ["stamp.pdf", source]]);
      expect(await runQpdfCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(input); expect(files.get("stamp.pdf")).toEqual(source);
    }
    const document = PdfDocument.load(output), result = document.getPage(0);
    const [x0, y0, x1, y1] = fixture.sourceTrim ?? fixture.sourceCrop ?? fixture.sourceBox ?? [0, 0, 300, 200];
    const target = `q\n1 0 0 1 0 0 cm\n/QTgt Do\nQ\n`, overlay = `q\n${fixture.matrix} cm\n${x0} ${y0} ${x1! - x0!} ${y1! - y0!} re W n\n${grouped ? "/QStp1 Do" : sourceContent}\nQ\n`;
    const targetForms = document.cos.resolveDict(dictGet(result.getResourcesDict(), "XObject"))!;
    const targetForm = document.cos.resolve(dictGet(targetForms, "QTgt"));
    if (targetForm?.kind !== "stream") throw new Error("Missing target form");
    expect(dictGet(targetForm.dict, "BBox")).toMatchObject({ kind: "array", items: (fixture.trim ?? fixture.crop ?? [0, 0, 300, 200]).map(value => ({ kind: "number", value })) });
    expect(new TextDecoder().decode(document.cos.decodeStream(targetForm))).toBe(targetContent);
    if (grouped) {
      const forms = targetForms;
      const form = document.cos.resolve(dictGet(forms, "QStp1"));
      expect(form?.kind).toBe("stream");
      if (form?.kind !== "stream") throw new Error("Missing stamp form");
      expect(dictGet(form.dict, "BBox")).toMatchObject({ kind: "array", items: [x0, y0, x1, y1].map(value => ({ kind: "number", value })) });
      expect(new TextDecoder().decode(document.cos.decodeStream(form))).toBe(sourceContent);
    }
    expect(new TextDecoder().decode(result.getRawContentStream())).toBe(mode === "overlay" ? target + overlay : overlay + target);
    expect(document.pageCount).toBe(1);
    expect(result.getMediaBox()).toEqual([0, 0, 300, 200]);
    expect(result.getCropBox()).toEqual(fixture.crop ?? [0, 0, 300, 200]);
    expect(result.getRotation()).toBe(fixture.rotation ?? 0);
    const unit = document.cos.resolve(dictGet(result.dict, "UserUnit"));
    expect(unit?.kind === "number" ? unit.value : undefined).toBe(fixture.unit);
    expect(result.getTrimBox()).toEqual(fixture.trim ?? fixture.crop ?? [0, 0, 300, 200]);
  });
}

function groupStamp(kind = "isolated") {
  const base = PdfDocument.create(), stamp = PdfDocument.create();
  const box = cosArray([0, 0, 200, 200].map(n => cosNumber(n)));
  const existing = base.cos.allocateObject(cosStream(new TextEncoder().encode("0 0 5 5 re f"), {
    dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: box })
  }));
  const resources = base.cos.allocateObject(cosDict({ XObject: base.cos.allocateObject(cosDict({ QStp1: existing })) }));
  for (const content of ["0 1 0 rg 0 0 200 200 re f", "0 1 0 rg 0 0 10 200 re f", "0 0 1 rg 0 0 200 200 re f"]) {
    const page = base.addPage([200, 200]);
    dictSet(page.dict, "Resources", resources);
    page.setRawContentStream(new TextEncoder().encode(content + "\n/QStp1 Do"));
  }
  const other = stamp.addPage([200, 200]);
  const sourceContent = "/GS gs 1 0 0 rg 20 20 120 120 re f 0 0 1 rg 60 60 120 120 re f";
  other.setRawContentStream(new TextEncoder().encode(sourceContent));
  dictSet(other.getResourcesDict(), "ExtGState", stamp.cos.allocateObject(cosDict({ GS: stamp.cos.allocateObject(cosDict({
    ca: cosNumber(0.5), BM: cosName("Multiply")
  })) })));
  dictSet(other.getResourcesDict(), "ColorSpace", stamp.cos.allocateObject(cosDict({ BlendRGB: cosName("DeviceRGB") })));
  if (kind !== "absent") {
    const group = cosDict({ S: cosName("Transparency"), CS: cosName("DeviceRGB"), I: cosBool(kind !== "nonisolated"), K: cosBool(kind === "knockout") });
    if (kind === "indirect") for (const key of ["CS", "I", "K"]) dictSet(group, key, stamp.cos.allocateObject(dictGet(group, key)!));
    dictSet(other.dict, "Group", kind === "indirect" ? stamp.cos.allocateObject(group) : group);
  }
  return { input: base.save(), source: stamp.save(), sourceContent };
}

for (const kind of ["isolated", "nonisolated", "absent", "indirect", "knockout"]) for (const mode of ["overlay", "underlay"]) {
  it(`preserves ${kind} stamp compositing for repeated ${mode} and object-stream rewrites`, async () => {
    const { input, source, sourceContent } = groupStamp(kind), fs = createMemoryFuseFileSystem();
    const args = ["in.pdf", `--${mode}`, "stamp.pdf", "--repeat=1", "--", "--object-streams=generate", "out.pdf"];
    try {
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", source);
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write() { throw new Error("Unexpected stdout"); } },
        stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
      });
      expect(result.exitCode).toBe(0);
      const output = await readFuseFile(fs, "/out.pdf"), document = PdfDocument.load(output);
      expect(document.pageCount).toBe(3);
      for (const page of document.getPages()) {
        expect(dictGet(page.dict, "Group")).toBeUndefined();
        const forms = document.cos.resolveDict(dictGet(page.getResourcesDict(), "XObject"))!;
        const target = document.cos.resolve(dictGet(forms, "QTgt"));
        if (target?.kind !== "stream") throw new Error("Missing target form");
        const targetResources = document.cos.resolveDict(dictGet(target.dict, "Resources"))!;
        const targetForms = document.cos.resolveDict(dictGet(targetResources, "XObject"))!;
        expect(document.cos.resolve(dictGet(targetForms, "QStp1"))?.kind).toBe("stream");
        expect(new TextDecoder().decode(document.cos.decodeStream(target))).toContain("/QStp1 Do");
        const content = new TextDecoder().decode(page.getRawContentStream());
        expect(content).toContain("/QTgt Do");
        if (kind === "absent") { expect(content).toContain(sourceContent.slice(sourceContent.indexOf(" gs"))); continue; }
        const stamps = forms.entries.filter(entry => entry.key.decoded !== "QTgt");
        expect(stamps).toHaveLength(1);
        const entry = stamps[0]!, form = document.cos.resolve(entry.value);
        expect(form?.kind).toBe("stream");
        if (form?.kind !== "stream") throw new Error("Missing stamp form");
        expect(new TextDecoder().decode(document.cos.decodeStream(form))).toBe(sourceContent);
        const group = document.cos.resolveDict(dictGet(form.dict, "Group"))!;
        expect(document.cos.resolve(dictGet(group, "S"))).toMatchObject({ kind: "name", decoded: "Transparency" });
        expect(document.cos.resolve(dictGet(group, "CS"))).toMatchObject({ kind: "name", decoded: "DeviceRGB" });
        expect(document.cos.resolve(dictGet(group, "I"))).toMatchObject({ kind: "boolean", value: kind !== "nonisolated" });
        expect(document.cos.resolve(dictGet(group, "K"))).toMatchObject({ kind: "boolean", value: kind === "knockout" });
        const formResources = document.cos.resolveDict(dictGet(form.dict, "Resources"))!;
        const states = document.cos.resolveDict(dictGet(formResources, "ExtGState"))!;
        expect(document.cos.resolveDict(dictGet(states, "GS"))).toBeDefined();
        const colors = document.cos.resolveDict(dictGet(formResources, "ColorSpace"))!;
        expect(document.cos.resolve(dictGet(colors, "BlendRGB"))).toMatchObject({ kind: "name", decoded: "DeviceRGB" });
        const call = content.indexOf(`/${entry.key.decoded} Do`);
        expect(call).toBeGreaterThanOrEqual(0);
        expect(call < content.indexOf("/QTgt Do")).toBe(mode === "underlay");
      }
      // The buffered SDK uses a separate implementation; its complete output must agree.
      const files = new Map([["in.pdf", input], ["stamp.pdf", source]]);
      expect(await runQpdfCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(files.get("out.pdf")).toEqual(output);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseFile(fs, "/stamp.pdf")).toEqual(source);
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["budget", "cancel", "write", "none"]) it(`cleans grouped stamp staging after ${failure}`, async () => {
  const { input, source, sourceContent } = groupStamp("indirect"), fs = createMemoryFuseFileSystem();
  const memoryBudget = new PdfMemoryBudget(failure === "budget" ? 2048 : 16 * 1024 * 1024);
  const controller = new AbortController(), reason = new Error("stop group storage");
  let opens = 0, closes = 0, copies = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      const bytes = args[3];
      expect(bytes.buffer.byteLength).toBeLessThanOrEqual(65536);
      if (new TextDecoder().decode(bytes).includes(sourceContent) && ++copies === 2) {
        if (failure === "cancel") controller.abort(reason);
        if (failure === "write") throw reason;
      }
      return fs.write!(...args);
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle = await fs.open(...args); opens++; return handle; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const entry = await fs.createAnonymous!(...args); opens++; return entry; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closes++; await fs.release(...args); };
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file stamp I/O forbidden"); };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  try {
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", source);
    const original = new TextEncoder().encode("KEEP"); await writeFuseFile(fs, "/out.pdf", original);
    const pending = createQpdfCommand().execute({ command: "qpdf", args: ["in.pdf", "--overlay", "stamp.pdf", "--repeat=1", "--", "out.pdf"],
      fs: guarded, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: controller.signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} }, stderr: { async write() {} } });
    if (failure === "none") expect((await pending).exitCode).toBe(0);
    else {
      if (failure === "budget") await expect(pending).rejects.toThrow("working-memory");
      else { await expect(pending).rejects.toBe(reason); expect(copies).toBe(2); }
      expect(await readFuseFile(fs, "/out.pdf")).toEqual(original);
    }
    expect(memoryBudget.liveBytes).toBe(0);
    expect(opens).toBe(closes);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});


it("keeps retained stamp admission linear across a wide page parent", async () => {
  async function stampPages(count: number) {
    const base = PdfDocument.create(), stamp = PdfDocument.create();
    const shared = base.cos.allocateObject(cosDict({}));
    for (let i = 0; i < count; i++) {
      const page = base.addPage([200, 200]);
      dictSet(page.dict, "Resources", shared);
      page.setRawContentStream(new TextEncoder().encode("0 0 1 rg 20 20 40 40 re f"));
    }
    const other = stamp.addPage([200, 200]);
    dictSet(other.dict, "Group", cosDict({ S: cosName("Transparency"), I: cosBool(true) }));
    other.setRawContentStream(new TextEncoder().encode("1 0 0 rg 30 30 40 40 re f"));
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(512 * 1024 * 1024);
    const reserve = memoryBudget.reserve.bind(memoryBudget); let peak = 0;
    memoryBudget.reserve = bytes => { const release = reserve(bytes); peak = Math.max(peak, memoryBudget.liveBytes); return release; };
    try {
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", serializeCosDocument({ objects: [...base.cos.objects.values()], rootRef: base.cos.rootRef }));
      await writeFuseFile(fs, "/stamp.pdf", stamp.save());
      const result = await createQpdfCommand().execute({ command: "qpdf", args: ["in.pdf", "--overlay", "stamp.pdf", "--repeat=1", "--", "out.pdf"],
        fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
        stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } } });
      expect(result.exitCode).toBe(0);
      expect(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).pageCount).toBe(count);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      return peak;
    } finally { await fs.destroy(); }
  }
  const small = await stampPages(100), large = await stampPages(200);
  expect(large).toBeLessThan(small * 2.2);
});

// Recorded QPDF 12.4.2 result: green, then red, then the base on page 5.
for (const retained of [false, true]) for (const mode of ["underlay", "overlay"]) for (const combined of [false, true]) {
  it(`duplicate destinations retain source paint order (${retained ? "retained" : "buffered"}, ${mode}, combined=${combined})`, async () => {
    const input = readFileSync(new URL("../packages/safe-bash-rust/tests/fixtures/qpdf-underlay-base5.pdf", import.meta.url));
    const source = readFileSync(new URL("../packages/safe-bash-rust/tests/fixtures/qpdf-underlay-stamp3.pdf", import.meta.url));
    const args = ["in.pdf", `--${mode}`, "stamp.pdf", "--from=2,2,1", "--to=5,2,5", "--",
      ...(combined ? ["--overlay", "stamp.pdf", "--from=3", "--to=5", "--"] : []), "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/stamp.pdf", source);
        await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
        });
        expect(result.exitCode).toBe(0); output = await readFuseFile(fs, "/out.pdf");
        expect(Buffer.from(await readFuseFile(fs, "/in.pdf"))).toEqual(Buffer.from(input));
        expect(Buffer.from(await readFuseFile(fs, "/stamp.pdf"))).toEqual(Buffer.from(source));
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map<string, Uint8Array>([["in.pdf", input], ["stamp.pdf", source], ["out.pdf", new TextEncoder().encode("KEEP")]]);
      expect(await runQpdfCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      output = files.get("out.pdf")!;
    }
    const document = PdfDocument.load(output), original = PdfDocument.load(input);
    expect(document.pageCount).toBe(5);
    for (let i = 0; i < 5; i++) {
      const page = document.getPage(i), before = original.getPage(i);
      expect(page.getMediaBox()).toEqual(before.getMediaBox());
      expect(page.getCropBox()).toEqual(before.getCropBox());
      expect(page.getRotation()).toBe(before.getRotation());
      if (i !== 1 && i !== 4) expect(page.getRawContentStream()).toEqual(before.getRawContentStream());
    }
    const content = new TextDecoder().decode(document.getPage(4).getRawContentStream());
    expect(content.indexOf("0.1 0.7 0.2 rg")).toBeLessThan(content.indexOf("0.8 0.2 0.1 rg"));
    const bitmap = renderPdfPageToBitmap(output, 4, { dpi: 72 });
    const offset = (110 * bitmap.width + 80) * 4;
    expect(Array.from(bitmap.data.slice(offset, offset + 3))).toEqual(combined ? [26, 77, 204] : [204, 51, 26]);
  });
}

// QPDF 11.9.0 and 12.4.3 agree: the target Form clips away the red border.
for (const mode of ["overlay", "underlay"]) for (const fixture of ["media", "trim", "group"]) for (const retained of [false, true]) {
  it(`clips target painting to its effective print box (${mode}, ${fixture}, retained=${retained})`, async () => {
    const trimmed = fixture !== "media";
    const base = PdfDocument.create(), stamp = PdfDocument.create();
    const page = base.addPage([120, 100]), other = stamp.addPage([120, 100]);
    if (trimmed) dictSet(page.dict, "TrimBox", cosArray([20, 20, 100, 80].map(n => cosNumber(n))));
    page.setRawContentStream(new TextEncoder().encode("1 0 0 rg 0 0 120 100 re f 0 1 0 rg 20 20 80 60 re f"));
    other.setRawContentStream(new TextEncoder().encode("0 0 1 rg 50 40 20 20 re f"));
    if (fixture === "group") {
      dictSet(page.dict, "Group", base.cos.allocateObject(cosDict({ S: cosName("Transparency"), I: cosBool(true), K: cosBool(false), CS: cosName("DeviceRGB") })));
      dictSet(page.getResourcesDict(), "ExtGState", base.cos.allocateObject(cosDict({ GS: cosDict({ ca: cosNumber(1) }) })));
      page.setRawContentStream(new TextEncoder().encode("/GS gs 1 0 0 rg 0 0 120 100 re f 0 1 0 rg 20 20 80 60 re f"));
      dictSet(other.getResourcesDict(), "ExtGState", cosDict({ GS: cosDict({ ca: cosNumber(0.5) }) }));
    }
    const files = new Map([["in.pdf", base.save()], ["stamp.pdf", stamp.save()]]);
    const args = ["in.pdf", `--${mode}`, "stamp.pdf", "--", "out.pdf"];
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", files.get("in.pdf")!);
        await writeFuseFile(fs, "/stamp.pdf", files.get("stamp.pdf")!);
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
        });
        expect(result.exitCode).toBe(0);
        files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
      } finally { await fs.destroy(); }
    } else expect(await runQpdfCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("out.pdf")!;
    if (fixture === "group") {
      const document = PdfDocument.load(output), result = document.getPage(0);
      const forms = document.cos.resolveDict(dictGet(result.getResourcesDict(), "XObject"))!;
      const target = document.cos.resolve(dictGet(forms, "QTgt"));
      if (target?.kind !== "stream") throw new Error("Missing target form");
      const group = document.cos.resolveDict(dictGet(target.dict, "Group"))!;
      expect(document.cos.resolve(dictGet(group, "I"))).toMatchObject({ kind: "boolean", value: true });
      const resources = document.cos.resolveDict(dictGet(target.dict, "Resources"))!;
      const states = document.cos.resolveDict(dictGet(resources, "ExtGState"))!;
      expect(dictGet(document.cos.resolveDict(dictGet(states, "GS"))!, "ca")).toMatchObject({ kind: "number", value: 1 });
      const stampStates = document.cos.resolveDict(dictGet(result.getResourcesDict(), "ExtGState"))!;
      expect(dictGet(document.cos.resolveDict(dictGet(stampStates, "GS"))!, "ca")).toMatchObject({ kind: "number", value: 0.5 });
    }
    const bitmap = renderPdfPageToBitmap(output, 0, { dpi: 72 });
    expect([bitmap.width, bitmap.height]).toEqual([120, 100]);
    for (const [x, y, expected] of [
      [10, 50, trimmed ? [255, 255, 255] : [255, 0, 0]],
      [30, 50, [0, 255, 0]],
      [60, 50, mode === "overlay" ? [0, 0, 255] : [0, 255, 0]],
    ] as const) {
      expect([...bitmap.data.slice((y * 120 + x) * 4, (y * 120 + x) * 4 + 3)]).toEqual(expected);
    }
  });
}
