import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";

const cases = [
  "# ignored\na=first\nb:Yes\na=last\nc=Off\nx=y:z\n",
  "FieldName: a&amp;b\nFieldValue: first\nFieldValue: second\n---\nFieldType: Button\nFieldName: c\nFieldValue: \n",
  '<xfdf><fields><field name="parent"><field name="child"><value>one&amp;two</value><value>three</value></field><field name="flag"><value>Off</value></field></field></fields></xfdf>',
  '<?xml version="1.0"?><xfdf><field name="a"><value>Yes</value><value>text</value></field><field name="a"><value>last</value></field></xfdf>',
  '<fields><field name="x"/><field name=""><field name="a"><value>one<b/>two</value></field></field></fields>',
  '%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (a) /V (first) >> << /T (flag) /V /Off >> << /T (a) /V [(one) /Two] >>] >> >> endobj',
  '%FDF-1.2\n1 0 obj << /FDF << /Fields [2 0 R] >> >> endobj\n2 0 obj << /Kids [3 0 R] /T (parent) >> endobj\n3 0 obj << /T (child) /V 42 >> endobj',
  '%FDF-1.2\n3 0 obj << /T (child) /V /On >> endobj\n2 0 obj << /T (parent) /Kids [3 0 R] >> endobj\n1 0 obj << /FDF << /Fields [2 0 R] >> >> endobj',
  '%FDF-1.2\n<< /T (root) /Kids [<< /V true /T (a) >> << /T (b) /V <FEFF006500E9> >>] >>',
  'prefix /FDF ignored /Fields << /T /named /V /custom >>',
  'prefix <fields><field name="a"><value>&#x1F600;</value></field></fields>',
  'prefix\nFieldName: a\nFieldValue: one\nFieldValue: On\nFieldValue: two',
  ' \uFEFF\n<xfdf><field name="a"><value>é😀</value></field></xfdf>',
  '%FDF-1.2\n<< /T (before) /Other << /T (inline) /V (early) >> /T (after) /V (late) /Kids [<< /T (kid) /V /Off >>] >>',
  '%FDF-1.2\n<< /Fields [3 0 R << /T (a) /V (inline) >> 2 0 R] >> 2 0 obj << /T (a) /V (second) >> endobj 3 0 obj << /T (a) /V (first) >> endobj',
  '%FDF-1.2\n<< /Fields [2 0 R] >> 2 0 obj << /T (root) /Kids [2 0 R] /V (value) >> endobj',
  '%FDF-1.2\n1 0 obj << /T (first) /V (one) >> endobj 1 0 obj << /T (last) /V (two) >> endobj << /Fields [1 0 R] >>',
  '%FDF-1.2\n<< /T (array) /V [(a) [(ignored)] /B (c)] >> << /T (empty) /V [] >>',
  '<fields><FIELD name="a"><VALUE>On</value></FIELD><field xname="b"><value>last</value></field></fields>',
  'a=first\nb=On\na=last\n<?xml late',
  '',
];
it.each(cases)("preserves form-data parsing: %s", async text => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const bytes = new TextEncoder().encode(text); await writeFuseFile(fs, "/input",bytes);
  const source=await PdfFileSource.open(fs,"/input",{chunkBytes:7});
  try { const actual=[]; for await (const row of parseRetainedFormData(source,{fs:fs,directory:"/scratch"})) actual.push([row.name,row.value]); expect(actual).toEqual([...parseFormDataBytes(bytes)]); }
  finally {await source.close();}
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["text","xfdf","fdf"])("handles chunk boundaries and distant %s format markers",async format=>{
  const text=" ".repeat(4094)+(format==="text"?"name=value\n"+"# comment\n".repeat(2048)+"FieldName: last\nFieldValue: value":format==="xfdf"?'<xfdf><fields><field name="'+"a".repeat(4090)+'"><value>'+"é😀&amp;".repeat(700)+'</value></field></fields></xfdf>':'%FDF-1.2\n<< /T ('+"a".repeat(4090)+') /V ('+"value".repeat(1024)+') >>');
  const bytes=new TextEncoder().encode(text),fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/input",bytes);const source=await PdfFileSource.open(fs,"/input",{chunkBytes:17});
  try{const rows=[];for await(const row of parseRetainedFormData(source,{fs:fs,directory:"/scratch"}))rows.push([row.name,row.value]);expect(rows).toEqual([...parseFormDataBytes(bytes)]);}finally{await source.close();}expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([256,512])("stages %i generated FDF fields with bounded caller writes",async count=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");let writes=0,outstanding=0;
  const guarded={...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {expect(outstanding).toBe(0);expect(args[3].buffer.byteLength).toBeLessThanOrEqual(65536);writes++;outstanding+=args[3].length;try{await Promise.resolve();return await fs.write!(...args);}finally{outstanding-=args[3].length;}}};
  async function* chunks(){const buffer=new Uint8Array(64),encoder=new TextEncoder();for(let i=-1;i<count;i++){const bytes=encoder.encode(i<0?"%FDF-1.2\n":`<< /T (field${i}) /V (value${i}) >>\n`);buffer.set(bytes);yield buffer.subarray(0,bytes.length);}}
  const source=await PdfFileSource.fromStream(guarded,"/scratch",chunks());
  try{let index=0;for await(const row of parseRetainedFormData(source,{fs:guarded,directory:"/scratch"})){expect(row).toEqual({name:`field${index}`,value:[`value${index}`]});index++;await Promise.resolve();}expect(index).toBe(count);}finally{await source.close();}
  expect(writes).toBeGreaterThan(0);expect(outstanding).toBe(0);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["cancel","write","return","malformed"])("releases parser backing after %s",async mode=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/input",new TextEncoder().encode(mode==="malformed"?'<fields><field name="a"><value>&#99999999;</value></field>':"%FDF-1.2\n"+"<< /T (field) /V (value) >>\n".repeat(512)));
  const controller=new AbortController(),reason=new Error("parser storage failed");let writes=0;
  const guarded={...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {if(++writes>8&&(mode==="write"||mode==="cancel")){if(mode==="cancel")controller.abort(reason);throw reason;}return fs.write!(...args);}};
  const source=await PdfFileSource.open(guarded,"/input"),rows=parseRetainedFormData(source,{fs:guarded,directory:"/scratch"},{signal:controller.signal});
  try{if(mode==="return"){expect((await rows.next()).done).toBe(false);await rows.return(undefined);}else if(mode==="malformed")await expect(rows.next()).rejects.toBeInstanceOf(RangeError);else await expect(rows.next()).rejects.toBe(reason);}
  finally{await rows.return(undefined);await source.close();}expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["", "ns0:", "XF:"])("parses XFDF qualified names %s with and without a declaration", async prefix => {
  for (const declaration of ["", '<?xml version="1.0"?>']) {
    const text = `${declaration}<${prefix}xfdf xmlns${prefix ? `:${prefix.slice(0, -1)}` : ''}="http://ns.adobe.com/xfdf/"><${prefix}fields><${prefix}field name="parent"><${prefix}field name="child&amp;name"><${prefix}value>one&amp;two&#10;é</${prefix}value><${prefix}value>three</${prefix}value></${prefix}field><${prefix}field name="empty"><${prefix}value></${prefix}value></${prefix}field><${prefix}field name="flag"><${prefix}value>Off</${prefix}value></${prefix}field></${prefix}field></${prefix}fields></${prefix}xfdf>`;
    const bytes = new TextEncoder().encode(text);
    const expected = [["parent.child&name", ["one&two\né", "three"]], ["parent.empty", []], ["parent.flag", ["Off"]]];
    expect([...parseFormDataBytes(bytes)]).toEqual(expected);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", {chunkBytes: 7});
    try {
      const rows = [];
      for await (const row of parseRetainedFormData(source, {fs:fs, directory: "/scratch"})) rows.push([row.name, row.value]);
      expect(rows).toEqual(expected);
    } finally { await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});

it("preserves repeated XFDF state-like choice strings", () => {
  const data = new TextEncoder().encode('<xfdf><fields><field name="choices"><value>Yes</value><value>On</value><value>Off</value></field></fields></xfdf>');
  expect([...parseFormDataBytes(data)]).toEqual([["choices", ["Yes", "On", "Off"]]]);
});

// Exercise cleanup after spill with an explicit one-page cache.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...args: ConstructorParameters<typeof storage.PagedStorage>) { super(args[0], args[1] ?? 1, args[2]); }
  } };
});

for (const encoding of ["UTF-8", "UTF-16LE", "UTF-16BE"]) {
  for (const bom of [false, true]) {
    it(`decodes ${encoding} XFDF (BOM=${bom}) across single-byte chunks`, async () => {
      const xml = `<?xml version="1.0" encoding="${encoding}"?><xfdf><fields><field name="answer"><value>NEW😀</value></field></fields></xfdf>`;
      const bytes = encoding === "UTF-8" ? new TextEncoder().encode((bom ? "\uFEFF" : "") + xml) : new Uint8Array((xml.length + Number(bom)) * 2);
      if (encoding !== "UTF-8") {
        const view = new DataView(bytes.buffer), text = (bom ? "\uFEFF" : "") + xml;
        for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), encoding === "UTF-16LE");
      }
      const expected = [["answer", ["NEW😀"]]];
      expect([...parseFormDataBytes(bytes)]).toEqual(expected);
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
      const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 1 });
      try {
        const rows = []; for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push([row.name, row.value]);
        expect(rows).toEqual(expected);
      } finally { await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  }
}

it("rejects unsupported XML encodings and cleans retained storage", async () => {
  const bytes = new TextEncoder().encode(`<?xml version="1.0" encoding = 'ISO-8859-1'?><xfdf><fields><field name="answer"><value>NEW</value></field></fields></xfdf>`);
  expect(() => parseFormDataBytes(bytes)).toThrow("Unsupported XFDF encoding");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 1 });
  try { await expect(parseRetainedFormData(source, { fs, directory: "/scratch" }).next()).rejects.toThrow("Unsupported XFDF encoding"); }
  finally { await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([
  [0xff, 0xfe, 0x3c],
  [0xfe, 0xff, 0xd8, 0x00],
  [0xff, 0xfe, 0, 0, 0x3c, 0, 0, 0],
  [0, 0, 0xfe, 0xff, 0, 0, 0, 0x3c],
])("rejects malformed or unsupported Unicode form bytes %j", async (...input) => {
  const bytes = new Uint8Array(input);
  expect(() => parseFormDataBytes(bytes)).toThrow();
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 1 });
  try { await expect(parseRetainedFormData(source, { fs, directory: "/scratch" }).next()).rejects.toThrow(); }
  finally { await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["literal", "indirect", "hex", "plain overwrite"])("preserves FDF rich values: %s", async mode => {
  const richValue = mode === "hex" ? '<body><p>é</p></body>' : '<body><p>rich</p></body>';
  const encoded = mode === "hex" ? `<${Buffer.from([0xfe, 0xff, ...[...richValue].flatMap(c => [0, c.charCodeAt(0)])]).toString("hex")}>` : `(${richValue})`;
  const bytes = new TextEncoder().encode(`%FDF-1.2\n<< /Fields [<< /T (parent) /Kids [<< /T (child) /V (plain) /RV ${mode === "indirect" ? "2 0 R" : encoded} >>] >> ${mode === "plain overwrite" ? "<< /T (parent.child) /V (last) >>" : ""}] >>\n2 0 obj ${encoded} endobj`);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 7 });
  try {
    const rows = []; for await (const row of parseRetainedFormData(source, { fs, directory: "/scratch" })) rows.push(row);
    // Hex strings carry UTF-16BE across small input chunks.
    expect(rows).toEqual([{ name: "parent.child", value: [mode === "plain overwrite" ? "last" : "plain"],
      ...(mode === "plain overwrite" ? {} : { richValue }) }]);
  } finally { await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});
