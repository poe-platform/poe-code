import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosStream, decodePdfString, dictGet, dictSet, encryptCosDocument, parseCosDocument } from "@poe-code/pdf-ast";
import { FsError } from "@poe-code/safe-fs/contracts";
import { createPdftkCommand } from "./index.js";

vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

const fixture = (name: string) => readFileSync(new URL(`../../pdf-ast/src/fixtures/ss5/${name}`, import.meta.url));
const expectedValues: Record<string, string> = JSON.parse(fixture("expected.json").toString());

for (const name of ["ss-5.pdf", "clear-linear.pdf", "encrypted-flat.pdf", "decrypted.pdf"]) it.each([false, true, "unsupported"])(`bounds SS-5 metadata operations and preserves its form (${name}, fill=%s)`, async fill => {
  const input = fixture(name), original = PdfDocument.load(input), fs = createMemoryFuseFileSystem();
  // PDFtk-java 3.3.3 keeps these literal /V names but selects /AS /Off.
  const unsupported = fill === "unsupported" ? { P5_hispanicorlatinoN_CB6: "1", P5_GenderM_CB14: "1", P5_Self_CB21: "yes" } : {};
  const values: Record<string, string> = { ...expectedValues, ...unsupported };
  const xfdf = fill === "unsupported" ? new TextEncoder().encode(`<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields>${Object.entries(values).map(([field, value]) => `<field name="topmostSubform[0].Page5[0].${field}[0]"><value>${value}</value></field>`).join("")}</fields></xfdf>`) : fixture("values.xfdf");
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/values.xfdf", xfdf);
  const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  const getattr = vi.spyOn(fs, "getattr");
  const args = createCommandArguments(["/input.pdf", ...(fill ? ["fill_form", "/values.xfdf"] : []), "output", "/output.pdf"]);
  let errors = "";
  try {
    const result = await createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args,
      fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, errors).toBe(0);
    // Includes input authentication and final atomic publication. The former
    // private linearization stage alone needed 35,098 metadata operations.
    expect(getattr.mock.calls.length).toBeLessThan(4000);
    const bytes = await readFuseFile(fs, "/output.pdf"), output = PdfDocument.load(bytes);
    expect(Buffer.from(await readFuseFile(fs, "/input.pdf"))).toEqual(input);
    expect(output.getPages()).toHaveLength(5);
    expect(new TextDecoder().decode(bytes.subarray(0, 1024)).includes("/Linearized")).toBe(name === "ss-5.pdf" || name === "clear-linear.pdf");
    for (let i = 0; i < 5; i++) {
      const content = (doc: PdfDocument) => doc.cos.resolve(dictGet(doc.getPage(i).dict, "Contents"));
      const before = content(original), after = content(output);
      expect(before?.kind).toBe("stream"); expect(after?.kind).toBe("stream");
      if (before?.kind === "stream" && after?.kind === "stream") expect(Buffer.from(after.rawBytes)).toEqual(Buffer.from(before.rawBytes));
    }
    const xfaPackets = (doc: PdfDocument) => {
      const form = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm"))!;
      const xfa = doc.cos.resolve(dictGet(form, "XFA"));
      if (xfa?.kind !== "array") throw new Error("Missing SS-5 XFA packets");
      return xfa.items.map(item => {
        const value = doc.cos.resolve(item);
        if (value?.kind === "string") return decodePdfString(value);
        if (value?.kind === "stream") return Buffer.from(doc.cos.decodeStream(value));
        throw new Error("Invalid XFA packet");
      });
    };
    expect(xfaPackets(output)).toEqual(xfaPackets(original));
    if (fill) {
      let selected = 0, matched = 0;
      for (const object of output.cos.objects.values()) {
        if (object.value.kind !== "dict") continue;
        const field = object.value, title = dictGet(field, "T");
        if (title?.kind !== "string") continue;
        const fieldName = decodePdfString(title).replace(/\[0\]$/, "");
        const expected = values[fieldName];
        if (expected === undefined) continue;
        matched++;
        const value = dictGet(field, "V");
        expect(value?.kind === "name" ? value.decoded : value?.kind === "string" ? decodePdfString(value) : undefined).toBe(expected);
        if (value?.kind === "name") {
          const state = Object.hasOwn(unsupported, fieldName) ? "Off" : expected;
          expect(dictGet(field, "AS")).toMatchObject({ kind: "name", decoded: state });
          const appearances = (doc: PdfDocument) => {
            const object = [...doc.cos.objects.values()].find(object => {
              const name = object.value.kind === "dict" ? dictGet(object.value, "T") : undefined;
              return name?.kind === "string" && decodePdfString(name) === decodePdfString(title);
            })!;
            if (object.value.kind !== "dict") throw new Error("Missing field");
            const normal = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(dictGet(object.value, "AP"))!, "N"))!;
            return normal.entries.map(entry => {
              const stream = doc.cos.resolve(entry.value);
              if (stream?.kind !== "stream") throw new Error("Missing checkbox artwork");
              return [entry.key.decoded, Buffer.from(stream.rawBytes)];
            });
          };
          const states = appearances(output);
          expect(states).toEqual(appearances(original));
          if (state === "Off") expect(states.map(([name]) => name)).not.toContain(expected);
          else expect(states.map(([name]) => name)).toContain(state);
          selected++;
        }
      }
      expect(matched).toBe(44);
      expect(selected).toBe(6);
      const fields = output.getFormFields();
      for (const [name, value] of Object.entries(values)) {
        const field = fields.find(field => field.name.endsWith(`.${name}[0]`));
        expect(field?.stateValue ?? field?.value).toBe(value);
      }
      const firstName = fields.find(field => field.name.endsWith(".P5_firstname_FLD[0]"))!.name;
      output.setFormField(firstName, "Edited again");
      expect(output.getFormFields().find(field => field.name === firstName)?.value).toBe("Edited again");
    } else expect(output.getFormFields()).toEqual(original.getFormFields());
    for (const result of created.mock.results) { const file = await result.value; expect(released).toHaveBeenCalledWith(file.ino, file.fh); }
  } finally { await fs.destroy(); }
});

it.each(["short-io", "mutation", "quota", "cancel", "wrong-password", "empty-password", "correct-password"])("preserves linearized output publication and XFA after %s", async mode => {
  const original = PdfDocument.create();
  dictSet(original.addPage().dict, "Contents", original.cos.allocateObject(cosStream(new Uint8Array(32768).fill(32), { compress: false })));
  const xfa = new TextEncoder().encode("<xdp><template>retained XFA bytes</template></xdp>");
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]), XFA: original.cos.allocateObject(cosStream(xfa, { compress: false })) }));
  const encrypted = mode.endsWith("password");
  const linearized = original.save({ linearize: true });
  const input = encrypted ? encryptCosDocument(parseCosDocument(linearized), { userPassword: "reader", ownerPassword: "owner" }) : linearized;
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/output.pdf", previous);
  const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
  const read = fs.read.bind(fs), write = fs.write!.bind(fs), reason = new Error("cancel linearization");
  let stage: Parameters<typeof fs.read>[0] | undefined, injected = false;
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    if (!stage && new TextDecoder().decode(args[3].subarray(0, 5)) === "%PDF-") stage = args[0];
    if (mode === "quota" && args[0] === stage) { injected = true; throw new FsError("ENOSPC"); }
    if (mode === "short-io") args[3] = args[3].subarray(0, 997);
    return write(...args);
  });
  vi.spyOn(fs, "read").mockImplementation(async (...args) => {
    if (mode === "short-io") args[3] = Math.min(args[3], 1021);
    const bytes = await read(...args);
    if (!injected && args[0] === stage && (mode === "mutation" || mode === "cancel")) {
      injected = true;
      if (mode === "mutation") await write(args[0], args[1], 0n, Uint8Array.of(0));
      else controller.abort(reason);
    }
    return bytes;
  });
  const password = mode === "correct-password" ? "reader" : mode === "wrong-password" ? "wrong" : "";
  const args = createCommandArguments(["/input.pdf", ...(encrypted ? ["input_pw", password] : []), "output", "/output.pdf", ...(mode === "correct-password" ? ["user_pw", "reader", "owner_pw", "owner"] : [])]);
  let errors = "";
  const operation = createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args,
    fs, memoryBudget, cwd: "/", env: { TMPDIR: "/" }, signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
  try {
    if (mode === "cancel") await expect(operation).rejects.toBe(reason);
    else if (mode === "mutation") { expect((await operation).exitCode).toBe(1); expect(errors).toContain("Retained PDF source changed after sealing"); }
    else if (mode === "quota") await expect(operation).rejects.toMatchObject({ code: "ENOSPC" });
    else expect((await operation).exitCode, errors).toBe(mode === "short-io" || mode === "correct-password" ? 0 : 1);
    if (["mutation", "quota", "cancel"].includes(mode)) expect(injected).toBe(true);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    if (mode === "short-io" || mode === "correct-password") {
      const bytes = await readFuseFile(fs, "/output.pdf"), output = PdfDocument.load(bytes, { password: "reader" });
      expect(new TextDecoder().decode(bytes.subarray(0, 1024))).toContain("/Linearized");
      const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
      const stream = output.cos.resolve(dictGet(form, "XFA"));
      expect(stream?.kind).toBe("stream");
      if (stream?.kind === "stream") expect(output.cos.decodeStream(stream)).toEqual(xfa);
      if (mode === "correct-password") expect(() => PdfDocument.load(bytes, { password: "wrong" })).toThrow();
    } else expect(await readFuseFile(fs, "/output.pdf")).toEqual(previous);
    for (const result of created.mock.results) { const file = await result.value; expect(released).toHaveBeenCalledWith(file.ino, file.fh); }
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { await fs.destroy(); }
});
