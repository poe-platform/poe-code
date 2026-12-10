import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNull, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf 12.4.2 expectations. Original: veraPDF corpus bb75f4f0073d9350dfd058c0162a367e6fadf25e,
// PDF_A-2b/6.1 File structure/6.1.12 Permissions/veraPDF test suite 6-1-12-t02-fail-a.pdf.
const expected = JSON.parse(readFileSync(new URL("./fixtures/signature-fields.json", import.meta.url), "utf8"));
const controls = JSON.parse(readFileSync(new URL("./fixtures/indirect-field-values.json", import.meta.url), "utf8"));
for (const fixture of ["input", "clean", "uncompressed", "inherited", ...Object.keys(controls)]) for (const route of ["command", "async", "sync"]) it(`preserves JSON form values (${fixture}, ${route})`, async () => {
  let input: Uint8Array;
  const inheritedValues: { value: string; defaultvalue: string }[] = [];
  if (fixture === "inherited") {
    const doc = PdfDocument.create(), page = doc.addPage();
    const value = doc.cos.allocateObject(cosDict({ Type: cosName("Sig"), Contents: cosString("signature") }));
    const fields = ["Tx", "Ch", "Sig"].map(type => {
      const currentValue = type === "Sig" ? value : doc.cos.allocateObject(cosString("selected"));
      const defaultValue = type === "Sig" ? value : doc.cos.allocateObject(cosString("default"));
      inheritedValues.push({ value: `${currentValue.objectNumber} 0 R`, defaultvalue: `${defaultValue.objectNumber} 0 R` });
      const parent = doc.cos.allocateObject(cosDict({ T: cosString(type), FT: doc.cos.allocateObject(cosName(type)),
        V: currentValue, DV: defaultValue,
        Ff: doc.cos.allocateObject(cosNumber(1)), Q: doc.cos.allocateObject(cosNumber(2)),
        Opt: doc.cos.allocateObject(cosArray([cosString("selected"), cosArray([cosString("export"), cosString("display")])])) }));
      const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), Parent: parent, V: doc.cos.allocateObject(cosNull()), T: cosString("child") }));
      dictSet(doc.cos.resolveDict(parent)!, "Kids", cosArray([widget]));
      return { parent, widget };
    });
    dictSet(page.dict, "Annots", cosArray(fields.map(field => field.widget)));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields.map(field => field.parent)) }));
    input = doc.save();
  } else if (fixture in controls) input = readFileSync(new URL(`./fixtures/${fixture}.pdf`, import.meta.url));
  else input = readFileSync(new URL(`./fixtures/signature-${fixture}.pdf`, import.meta.url));
  const args = ["--json", "in.pdf"];
  let stdout = "", stderr = "", exitCode: number;
  if (route === "command") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    exitCode = result.exitCode;
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), Buffer.from(input));
  } else {
    const files = new Map([["in.pdf", input]]);
    ({ stdout, stderr, exitCode } = route === "sync" ? runQpdfCliSync(args, files) : await runQpdfCli(args, files));
    assert.deepEqual(files.get("in.pdf"), input);
  }
  assert.equal(exitCode, 0, stderr);
  const json = JSON.parse(stdout);
  if (fixture === "inherited") {
    assert.equal(json.acroform.fields.length, 3);
    for (const [index, type] of ["Tx", "Ch", "Sig"].entries()) {
      const field = json.acroform.fields[index];
      assert.equal(field.value, inheritedValues[index]!.value);
      assert.equal(field.defaultvalue, inheritedValues[index]!.defaultvalue);
      assert.equal(field.fieldtype, `/${type}`); assert.equal(field.fullname, `${type}.child`);
      assert.equal(field.fieldflags, 1); assert.equal(field.quadding, 2);
      assert.deepEqual(field.choices, type === "Ch" ? ["selected", "display"] : []);
    }
  } else if (fixture in controls) {
    assert.equal(stderr, "");
    assert.deepEqual(json, controls[fixture]);
  } else {
    assert.deepEqual(json.acroform, expected[fixture].acroform);
    const value = json.qpdf[1][`obj:${json.acroform.fields[0].value}`].value;
    assert.ok(value["/Contents"].startsWith("b:"));
    assert.equal(createHash("sha256").update(value["/Contents"]).digest("hex"), expected[fixture].contentsSha256);
  }
});
