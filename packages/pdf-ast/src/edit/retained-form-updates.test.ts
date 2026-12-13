import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictDelete, dictGet, dictSet } from "../ast.js";
import { parseFormDataBytes, setDocumentFormField } from "./forms.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { parseRetainedFormData } from "./retained-form-data.js";
import { editRetainedDocument } from "./retained-graph.js";

it.each(["text", "button", "choice", "multi", "new", "direct", "nested", "password", "comb", "widgets", "duplicate", "repeated", "inherited", "button-widgets", "button-off"])("retains exact %s field update bytes", async mode => {
  const original = PdfDocument.create(); original.addPage();
  const field = cosDict({ T: cosString("field"), FT: cosName(mode.startsWith("button") ? "Btn" : mode === "choice" || mode === "multi" ? "Ch" : "Tx"), Rect: cosArray([0,0,120,20].map(v => cosNumber(v))) });
  if (mode === "choice" || mode === "multi") dictSet(field, "Opt", cosArray([cosArray([cosString("one"), cosString("First")]), cosString("two")]));
  if (["multi", "password", "comb", "widgets", "duplicate", "repeated", "inherited", "button-widgets", "button-off"].includes(mode)) dictSet(field,"Ff",cosNumber(1 << (mode === "multi" ? 21 : mode === "password" ? 13 : 24)));
  if(mode === "comb") dictSet(field,"MaxLen",cosNumber(8));
  if (mode === "widgets" || mode.startsWith("button-")) {
    const kid = original.cos.allocateObject(cosDict({Subtype:cosName("Widget"),Rect:cosArray([0,0,80,20].map(v=>cosNumber(v)))}));
    dictSet(field,"Kids",cosArray([kid]));
    if(mode.startsWith("button-")) dictSet(original.cos.resolveDict(kid)!, "AP", cosDict({N:cosDict({Selected:cosDict({}),Off:cosDict({})})}));
  }
  let entry = mode === "direct" ? field : original.cos.allocateObject(field);
  if(mode === "nested" || mode === "inherited") {
    if(mode === "inherited") dictDelete(field,"FT");
    entry = original.cos.allocateObject(cosDict({T:cosString("parent"),FT:cosName("Tx"),Q:cosNumber(2),DA:cosString("/Courier 9 Tf 1 0 0 rg"),Kids:cosArray([entry])}));
    if(mode === "inherited") dictSet(field,"Parent",entry);
  }
  if(mode !== "new") dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({Fields:cosArray(mode === "duplicate" ? [entry, cosDict({T:cosString("field"),FT:cosName("Tx")})] : [entry])}));
  const bytes = original.save(), expected = PdfDocument.load(bytes), name = (mode === "nested" || mode === "inherited") ? "parent.field" : "field", value = mode === "button-off" ? false : mode.startsWith("button") ? true : mode === "multi" ? "one,two" : "one";
  const updates = mode === "repeated" ? [{name,value}, {name:"new",value:false}, {name,value:"changed"}] : [{name,value}];
  for(const update of updates) setDocumentFormField(expected.cos,update.name,update.value);
  const fs=createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input",bytes); const storage={fs:fs,directory:"/scratch"};
  const source=await PdfFileSource.open(fs,"/input"), document=await PdfRetainedDocument.open(source,storage);
  try {
    const edited=await editRetainedDocument(document,storage,{formUpdates:updates});
    try { const chunks=[]; for await(const chunk of saveRetainedDocumentChunks(edited.document,storage)) chunks.push(chunk); expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.save()); }
    finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});


it.each(["producer", "cancel"])("cleans retained form updates after %s failure", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const input = PdfDocument.create(); input.addPage(); await writeFuseFile(fs, "/input", input.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  const controller = new AbortController(), reason = new Error("form producer failed");
  async function* updates() { yield {name:"first",value:"value"}; if(mode === "cancel") controller.abort(reason); else throw reason; yield {name:"last",value:true}; }
  try { await expect(editRetainedDocument(document, storage, {formUpdates:updates(),signal:controller.signal})).rejects.toBe(reason); }
  finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([32, 64])("streams %i generated updates through bounded caller writes", async count => {
  const fs=createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const original=PdfDocument.create(); original.addPage();
  await writeFuseFile(fs, "/input",original.save()); let writes=0, outstanding=0;
  const guarded={...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
          expect(outstanding).toBe(0); expect(args[3].buffer.byteLength).toBeLessThanOrEqual(65536); writes++; outstanding+=args[3].length;
          try {await Promise.resolve(); return await fs.write!(...args);} finally {outstanding-=args[3].length;}
        }};
  const storage={fs:guarded,directory:"/scratch"},source=await PdfFileSource.open(guarded,"/input"),document=await PdfRetainedDocument.open(source,storage);
  async function* updates(){for(let index=0;index<count;index++) yield {name:"field",value:"generated value ".repeat(256)};}
  try {
    const edited=await editRetainedDocument(document,storage,{formUpdates:updates()});
    try {let size=0; for await(const chunk of saveRetainedDocumentChunks(edited.document,storage)){expect(chunk.buffer.byteLength).toBeLessThanOrEqual(65536);size+=chunk.length;await Promise.resolve();} expect(size).toBeGreaterThan(count*4096);}
    finally {await edited.close();}
  } finally {await document.close();await source.close();}
  expect(writes).toBeGreaterThanOrEqual(count - 1); expect(writes).toBeLessThanOrEqual(count * 2); expect(outstanding).toBe(0);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

for (const kind of ["Tx", "Ch", "Btn"]) {
  it.each(["Yes", "On", "Off", true, false])(`preserves XFDF values and explicit SDK booleans in ${kind}: %s`, async value => {
    const original = PdfDocument.create(); const page = original.addPage([160, 60]);
    const field = original.cos.allocateObject(cosDict({ FT: cosName(kind), T: cosString("field"),
      Subtype: cosName("Widget"), DA: cosString("/Helv 12 Tf"), Ff: cosNumber(kind === "Ch" ? 1 << 17 : 0),
      Rect: cosArray([0, 0, 150, 30].map(v => cosNumber(v))),
      Opt: cosArray(["Yes", "On", "Off"].map(v => cosString(v))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({Fields: cosArray([field])}));
    const bytes = original.save(), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
    const data = new TextEncoder().encode(`<xfdf><fields><field name="field"><value>${value}</value></field></fields></xfdf>`);
    await writeFuseFile(fs, "/data", data);
    const expectedKind = typeof value === "boolean" ? "Btn" : kind;
    const expectedValue = typeof value === "boolean" ? value ? "Yes" : "Off" : value;
    const storage = {fs, directory: "/scratch"};
    const source = await PdfFileSource.open(fs, "/input"), dataSource = await PdfFileSource.open(fs, "/data");
    const document = await PdfRetainedDocument.open(source, storage);
    try {
      const buffered = PdfDocument.load(bytes);
      for (const [name, v] of typeof value === "boolean" ? [["field", value] as const] : parseFormDataBytes(data)) setDocumentFormField(buffered.cos, name, v);
      const edited = await editRetainedDocument(document, storage, {formUpdates: typeof value === "boolean" ? [{name: "field", value}] : parseRetainedFormData(dataSource, storage)});
      try {
        const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
        const retained = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        for (const result of [buffered, retained]) {
          const dict = result.cos.resolveDict(field)!;
          expect(dictGet(dict, "FT")).toMatchObject({kind: "name", decoded: expectedKind});
          expect(dictGet(dict, "V")).toMatchObject(expectedKind === "Btn" ? {kind: "name", decoded: expectedValue} : {kind: "string", bytes: cosString(expectedValue).bytes});
          if (expectedKind === "Btn") expect(dictGet(dict, "AS")).toMatchObject({kind: "name", decoded: expectedValue});
          else expect(result.getPage(0).renderToBitmap().data.some(byte => byte !== 255)).toBe(true);
        }
      } finally { await edited.close(); }
    } finally { await document.close(); await source.close(); await dataSource.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
