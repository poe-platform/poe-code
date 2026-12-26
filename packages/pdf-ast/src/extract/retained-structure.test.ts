import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { walkRetainedStructure } from "./retained-structure.js";
import { PdfFileSource } from "../source.js";
async function fixture(content: string | string[], amend?: (doc: PdfDocument) => void, backed = false) {
  const original=PdfDocument.create();const page=original.addPage();const stream=(text:string)=>original.cos.allocateObject(cosStream(new TextEncoder().encode(text)));
  dictSet(page.pageDict,"Contents",Array.isArray(content)?cosArray(content.map(stream)):stream(content));dictSet(page.pageDict,"Resources",cosDict({Properties:cosDict({Marked:cosDict({MCID:cosNumber(0)})})}));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!,"StructTreeRoot",cosDict({Type:cosName("StructTreeRoot"),RoleMap:cosDict({Fancy:cosName("H1")}),K:cosDict({S:cosName("Fancy"),Pg:page.ref,K:cosNumber(0)})}));amend?.(original);
  if(backed){const resources=original.cos.resolveDict(dictGet(page.pageDict,"Resources"))!;dictSet(resources,"Properties",original.cos.allocateObject(dictGet(resources,"Properties")!));}
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/input",original.save());const source=await PdfFileSource.open(fs,"/input");const backing=new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal:new AbortController().signal});const document=await PdfRetainedDocument.open(source,{fs:fs,directory:"/scratch"},{chunkBytes:64,...(backed?{valueArrays:{dictionaryStorage:backing,storedDictionaryKeys:["Properties"]}}:{})});
  return {document,fs,source,async close(){await document.close();await backing.close();await source.close();expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);}};
}
async function collect(document: PdfRetainedDocument, includeText=true){let output="";for await(const item of document.structure({includeText})){const pad="  ".repeat(item.depth);if(item.kind==="element")output+=pad+item.role+(item.mappedRole&&item.mappedRole!==item.role?` / ${item.mappedRole}`:"")+"\n";else if(item.kind==="object")output+=pad+`Object ${item.reference.objectNumber} ${item.reference.generationNumber}\n`;else{const decoder=new TextDecoder("utf-8", { ignoreBOM: true });let text="";for await(const bytes of item.contents())text+=decoder.decode(bytes,{stream:true});text+=decoder.decode();if(text)output+=pad+`"${text}"\n`;}}return output;}
it.each([
 {content:"/P << /MCID 0 >> BDC BT (one) Tj ET BT [(two) -150 (three)] TJ ET EMC",text:"one two three"},
 {content:"BT /P << /MCID 0 >> BDC (one) Tj /Span BMC (two) Tj EMC (three) Tj EMC ET",text:"one two three"},
 {content:"/P << /MCID 0 >> BDC BT (discard) Tj BT (keep) Tj ET EMC",text:"keep"},
 {content:"/P << /MCID 0 >> BDC BT (discard) Tj BT ET EMC",text:""},
 {content:"/P << /MCID 0 >> BDC BT (  padded  ) Tj ET BT ( end ) Tj ET EMC",text:"  padded    end "},
 {content:"/P << /MCID 0 >> BDC BT (left) Tj q (middle) Tj Q (right) Tj ET EMC",text:"left middle right"},
 {content:"q /P << /MCID 0 >> BDC BT (one) Tj Q (included) Tj EMC ET",text:"one included"},
 {content:"/P /Marked BDC BT (named) Tj ET EMC",text:"named"},
 {content:"/P << /MCID 0 >> BDC BT (left) Tj /P << /MCID 1 >> BDC (excluded) Tj EMC (right) Tj ET EMC",text:"left right"},
])("streams structure text preserving parser grouping: $text",async({content,text})=>{const f=await fixture(content);expect(await collect(f.document)).toBe('StructTreeRoot\n  Fancy / H1\n'+(text?`    "${text}"\n`:""));await f.close();});
it.each([false,true])("joins content ranges with named properties (backed=%s)",async backed=>{const f=await fixture(["/P /Marked BDC BT (left","right) Tj ET EMC"],undefined,backed);expect(await collect(f.document)).toContain('"leftright"');await f.close();});
it("inspects roles without decoding contents when text is disabled",async()=>{const f=await fixture("/P /Marked BDC BT (text) Tj ET EMC");const decode=vi.spyOn(f.document.objects,"decodeStream");expect(await collect(f.document,false)).toBe("StructTreeRoot\n  Fancy / H1\n");expect(decode).not.toHaveBeenCalled();await f.close();});

it.each([false, true])("does not read unused repeated page references (Pg=%s)", async withPage => {
  let pageNumber = 0;
  const attributes = cosDict({ O: cosName("Layout"), Placement: cosName("Block") });
  const f = await fixture("", doc => {
    const page = doc.getPage(0).ref;
    pageNumber = page.objectNumber;
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({
      RoleMap: cosDict({ Fancy: cosName("P") }),
      K: cosDict({ S: cosName("Document"), K: cosArray(Array.from({ length: 4 }, () =>
        doc.cos.allocateObject(cosDict({
          S: cosName("Fancy"), A: attributes, ...(withPage ? { Pg: page } : {}),
          K: cosDict({ Type: cosName("OBJR"), Obj: page, ...(withPage ? { Pg: page } : {}) }),
        })))) }),
    }));
  });
  const get = vi.spyOn(f.document.objects, "get");
  try {
    const input = await readFuseFile(f.fs, "/input");
    expect(await collect(f.document, false)).toBe("StructTreeRoot\n  Document\n" +
      `    Fancy / P\n      Object ${pageNumber} 0\n`.repeat(4));
    const reportedAttributes = [];
    for await (const item of f.document.structure({ includeText: false })) {
      if (item.kind === "element" && item.role === "Fancy") reportedAttributes.push(dictGet(item.dictionary, "A"));
    }
    expect(reportedAttributes).toMatchObject(Array.from({ length: 4 }, () => ({
      kind: "dict", entries: [
        { key: { decoded: "O" }, value: { kind: "name", decoded: "Layout" } },
        { key: { decoded: "Placement" }, value: { kind: "name", decoded: "Block" } },
      ],
    })));
    expect(await readFuseFile(f.fs, "/input")).toEqual(input);
    expect(get.mock.calls.filter(([objectNumber]) => objectNumber === pageNumber)).toEqual([]);
  } finally {
    get.mockRestore();
    await f.close();
  }
});

it("streams array MCIDs in order and skips content decoding without text", async () => {
  const f = await fixture("/P /Marked BDC BT (first) Tj ET EMC /P << /MCID 1 >> BDC BT (second) Tj ET EMC", doc => {
    const root = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot"))!;
    const element = doc.cos.resolveDict(dictGet(root, "K"))!;
    dictSet(element, "K", cosArray([cosNumber(1), cosNumber(0)]));
  });
  try {
    const decode = vi.spyOn(f.document.objects, "decodeStream");
    expect(await collect(f.document, false)).toBe("StructTreeRoot\n  Fancy / H1\n");
    expect(decode).not.toHaveBeenCalled();
    expect(await collect(f.document)).toBe('StructTreeRoot\n  Fancy / H1\n    "second"\n    "first"\n');
  } finally {
    await f.close();
  }
});

it("preserves element metadata separately from inherited MCR content",async()=>{
  const f=await fixture("/P /Marked BDC BT (  mcid  ) Tj ET EMC",doc=>{
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!,"StructTreeRoot",cosDict({K:cosArray([cosDict({S:cosName("Document"),Pg:doc.getPage(0).ref,ActualText:cosString("verbatim  "),K:cosDict({Type:cosName("MCR"),MCID:cosNumber(0)})}),cosDict({S:cosName("P"),Alt:cosString("fallback")})])}));
  });
  try {
    expect(await collect(f.document)).toBe('StructTreeRoot\n  Document\n    "  mcid  "\n  P\n');
    const metadata = [];
    for await (const item of f.document.structure({ includeText: true })) {
      if (item.kind === "element") for (const key of ["ActualText", "Alt"]) {
        const value = dictGet(item.dictionary, key);
        if (value?.kind === "string") metadata.push([key, decodePdfString(value)]);
      }
    }
    expect(metadata).toEqual([["ActualText", "verbatim  "], ["Alt", "fallback"]]);
  } finally { await f.close(); }
});
it("cleans staged MCID text on document close while its consumer is suspended",async()=>{
  const f=await fixture("/P /Marked BDC BT ("+"word ".repeat(1000)+") Tj ET EMC");const walk=f.document.structure({includeText:true});await walk.next();await walk.next();const item=(await walk.next()).value!;if(item.kind!=="text")throw new Error("missing text");const payload=item.contents();expect((await payload.next()).done).toBe(false);
  await f.close();await expect(payload.next()).rejects.toThrow("closed");expect((await walk.next()).done).toBe(true);
});
it("expires text handles when the structure walk advances",async()=>{
  const f=await fixture("/P /Marked BDC BT (text) Tj ET EMC");const walk=f.document.structure({includeText:true});await walk.next();await walk.next();const item=(await walk.next()).value!;if(item.kind!=="text")throw new Error("missing text");await walk.next();await expect(item.contents().next()).rejects.toThrow("closed");await f.close();
});
it("spills deep marked-content state",async()=>{
  const f=await fixture("/P /Marked BDC "+"/Span BMC ".repeat(97)+"BT (deep) Tj ET "+"EMC ".repeat(97)+"EMC");expect(await collect(f.document)).toContain('"deep"');await f.close();
});
it("skips active structure cycles without suppressing later sibling occurrences",async()=>{
  const f=await fixture("",doc=>{const child=doc.cos.allocateObject(cosDict({S:cosName("P")}));dictSet(doc.cos.resolveDict(child)!,"K",child);dictSet(doc.cos.resolveDict(doc.cos.rootRef)!,"StructTreeRoot",cosDict({K:cosArray([child,child])}));});expect(await collect(f.document,false)).toBe("StructTreeRoot\n  P\n  P\n");await f.close();
});
it("preserves Unicode whitespace and BOMs in structure text",async()=>{
  const f=await fixture("/P /Marked BDC BT <FEFFFEFF2003D83DDE42002000E92003> Tj ET EMC");expect(await collect(f.document)).toContain('"\uFEFF\u2003🙂 é\u2003"');await f.close();
});

it("preserves staging failures and cleans partial structure text",async()=>{
  const f=await fixture("/P /Marked BDC BT (text) Tj ET EMC");const baseline=await readFuseDirectory(f.fs, "/scratch"),failure=new Error("structure storage failed");
  const spy=vi.spyOn(f.fs,"write").mockRejectedValue(failure);
  await expect(collect(f.document)).rejects.toBe(failure);spy.mockRestore();expect(await readFuseDirectory(f.fs, "/scratch")).toEqual(baseline);await f.close();
});
it("yields to timers during staged structure-text reads",async()=>{
  const f=await fixture("/P /Marked BDC BT ("+"word ".repeat(2000)+") Tj ET EMC");const walk=f.document.structure({includeText:true});await walk.next();await walk.next();const item=(await walk.next()).value!;if(item.kind!=="text")throw new Error("missing text");
  let fired=false,count=0;const timer=setTimeout(()=>{fired=true;},0);for await(const ignored of item.contents()){count++;if(fired)break;}clearTimeout(timer);expect(fired).toBe(true);expect(count).toBeLessThan(150);await walk.return();await f.close();
});

it("accounts for retained structure font storage and cleans up on admission failure", async () => {
  const f = await fixture("/P /Marked BDC BT /F 12 Tf <01> Tj ET EMC", doc => {
    const cmap = doc.cos.allocateObject(cosStream(new TextEncoder().encode("1 beginbfchar <01> <00e1> endbfchar")));
    const resources = doc.cos.resolveDict(dictGet(doc.getPage(0).pageDict, "Resources"))!;
    dictSet(resources, "Font", cosDict({ F: cosDict({ Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), ToUnicode: cmap }) }));
  });
  try {
    const before = await readFuseDirectory(f.fs, "/scratch");
    const read = async () => {
      for await (const item of walkRetainedStructure(f.document, { fs: f.fs, directory: "/scratch" }, { includeText: true, maxDepth: 100, maxStagingBytes: 512, chunkBytes: 64 })) {
        if (item.kind === "text") for await (const chunk of item.contents()) expect(chunk.length).toBeLessThanOrEqual(64);
      }
    };
    await expect(read()).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(await readFuseDirectory(f.fs, "/scratch")).toEqual(before);
    expect(await collect(f.document)).toContain('"á"');
  } finally { await f.close(); }
});

// MCR /Stm selects the content stream; MCIDs are local to that stream.
it.each([true, false])("follows MCR streams and their resources (own resources=%s)", async ownResources => {
  const f = await fixture("/P << /MCID 0 >> BDC BT (page) Tj ET EMC", doc => {
    const page = doc.getPage(0);
    const resources = cosDict({
      Properties: cosDict({ Marked: cosDict({ MCID: cosNumber(0) }) }),
      Font: cosDict({ F: cosDict({ Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
        Encoding: cosDict({ Differences: cosArray([cosNumber(1), cosName("Z")]) }) }) }),
    });
    if (!ownResources) dictSet(page.pageDict, "Resources", resources);
    const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode("/P /Marked BDC BT /F 12 Tf <01> Tj ET EMC"), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))),
      ...(ownResources ? { Resources: resources } : {}),
    }) }));
    const root = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot"))!;
    const element = doc.cos.resolveDict(dictGet(root, "K"))!;
    dictSet(element, "K", cosArray([
      cosDict({ Type: cosName("MCR"), MCID: cosNumber(0), Stm: form }),
      cosDict({ Type: cosName("MCR"), MCID: cosNumber(0) }),
      cosNumber(0),
    ]));
  });
  try {
    expect(await collect(f.document)).toBe('StructTreeRoot\n  Fancy / H1\n    "Z"\n    "page"\n    "page"\n');
  } finally { await f.close(); }
});
