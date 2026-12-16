import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosNumber, decodeJpegToRgba, decodePng, dictSet, encodePng, encodeJpeg, PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli } from "./index.js";

it("matches the exact Poppler -list row for a 3x2 RGB image", async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([216, 144]);
  const pixels = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 0, 255]);
  page.drawImage(doc.embedRgbImage(3, 2, pixels), { x: 0, y: 0, width: 6, height: 4 });
  const input = doc.save();
  const result = await runPdfimagesCli(["-list", "in.pdf"], new Map([["in.pdf", input]]));
  expect(result).toEqual({
    exitCode: 0,
    stderr: "",
    stdout: "page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n"
      + "--------------------------------------------------------------------------------------------\n"
      + "   1     0 image       3     2  rgb     3   8  image  no         6  0    36    36   19B 106%\n",
  });
  await compareCommand(input, ["-list"]);
});

it.each([false, true])("streams retained image extraction without whole-file I/O (stdin=%s)", async stdin => {
  const doc = PdfDocument.create(); const page = doc.addPage([32,32]);
  page.drawImage(doc.embedRgbImage(2,2,new Uint8Array([255,0,0,0,255,0,0,0,255,255,255,255])),{x:0,y:0,width:16,height:16});
  const input = doc.save(); const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/tmp"); await writeFuseFile(fs, "/in.pdf", input);
  const expected = new Map([["in.pdf", input]]); await runPdfimagesCli(["-png","in.pdf","out"],expected);
  const read = vi.fn(async () => { throw new Error("whole read forbidden"); });
  const write = vi.fn(async () => { throw new Error("whole write forbidden"); });
  const injected = new Proxy(fs, { get(target, key) {
    if (key === "readFile") return read;
    if (key === "writeFile") return write;
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = createCommandArguments(["-png",stdin ? "-" : "in.pdf","out"]);
  const result = await createPdfimagesCommand({limits:{maxInputBytes:input.length}}).execute({command:"pdfimages",args:args.args,argumentValues:args,cwd:"/",env:{},fs:injected,stdin:(async function*(){if(stdin)for(let at=0;at<input.length;at+=37)yield input.slice(at,at+37);})(),signal:new AbortController().signal,stdout:{write:async()=>{}},stderr:{write:async()=>{}}});
  expect(result.exitCode).toBe(0); expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/out-000.png")).toEqual(expected.get("out-000.png"));expect(await readFuseDirectory(fs, "/tmp")).toEqual([]);
});

async function compareCommand(input: Uint8Array, flags: string[]) {
  const argv = [...flags,"in.pdf",...(flags.includes("-list") ? [] : ["out"])];
  const expected = new Map([["in.pdf",input]]); const reference = await runPdfimagesCli(argv, expected);
  const backing = createMemoryFuseFileSystem();
  const fs = new Proxy(backing, { get(target, key) {
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });await mkdirFusePath(fs, "/tmp");await writeFuseFile(fs, "/in.pdf", input);
  const args = createCommandArguments(argv);let stdout="",stderr="";
  const memoryBudget = new PdfMemoryBudget(128 * 1024 * 1024);
  const result = await createPdfimagesCommand().execute({command:"pdfimages",args:args.args,argumentValues:args,cwd:"/",env:{},fs:fs,memoryBudget,stdin:(async function*(){})(),signal:new AbortController().signal,stdout:{write:async bytes=>{await Promise.resolve();stdout+=new TextDecoder().decode(bytes);}},stderr:{write:async bytes=>{stderr+=new TextDecoder().decode(bytes);}}});
  expect(memoryBudget.liveBytes).toBe(0);
  expect({...result,stdout,stderr}).toEqual(reference);
  for(const [path,bytes] of expected)expect(await readFuseFile(fs, `/${path}`),path).toEqual(bytes);
  expect(await readFuseDirectory(fs, "/tmp")).toEqual([]);
  return { stdout, fs, files: expected };
}

it.each(["DeviceRGB", "DeviceGray", "DeviceCMYK"].flatMap(color => [8, 16].map(bits => ({ color, bits }))))("preserves short $color/$bits sample recovery in PNG", async ({ color, bits }) => {
  const { cosDict, cosName, cosStream } = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.create(), page = doc.addPage([8, 8]);
  const image = doc.cos.allocateObject(cosStream(Uint8Array.of(127), { compress: false, dict: cosDict({
    Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(2),
    ColorSpace: cosName(color), BitsPerComponent: cosNumber(bits),
  }) }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ I: image }));
  page.setRawContentStream("/I Do");
  const { files } = await compareCommand(doc.save(), ["-png"]);
  const bitmap = decodePng(files.get("out-000.png")!);
  expect([bitmap.width, bitmap.height]).toEqual([2, 2]);
  expect([...bitmap.data.filter((_, at) => at % 4 === 3)]).toEqual([255, 255, 255, 255]);
});

it("lists inline images with Poppler's object field and embedded size", async () => {
  const {cosStream,dictSet} = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.create(), page = doc.addPage([16,16]);
  const draw = "q 8 0 0 5 2 1 cm BI /W 2 /H 1 /BPC 8 /CS /RGB ID abcdef EI Q";
  dictSet(page.pageDict,"Contents",doc.cos.allocateObject(cosStream(new TextEncoder().encode(draw))));
  const {stdout} = await compareCommand(doc.save(),["-list"]);
  expect(stdout.split("\n")[2]).toBe("   1     0 image       2     1  rgb     3   8  image  no   [inline]      18    14    6B 100%");
});

it("lists effective PPI with Poppler precision and ties to even", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([3000,300]);
  const image = doc.embedRgbImage(2,3,new Uint8Array(18));
  for (const [width,height] of [[2304,48],[768,144],[0,24],[512,16],[0.000001,8]] as const)
    page.drawImage(image,{x:0,y:0,width,height});
  const {stdout} = await compareCommand(doc.save(),["-list"]);
  expect(stdout.trimEnd().split("\n").slice(2).map(row => row.trim().split(/\s+/).slice(12,14))).toEqual([
    ["0.062","4"],["0.188","2"],["inf","9"],["0.281","14"],["144000000","27"],
  ]);
});

it("writes 72 DPI to extracted files regardless of the image's scale on the page", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([32,32]);
  const image = doc.embedRgbImage(2,2,Uint8Array.from({length:12}, (_,i) => i*19));
  for (const width of [2,16]) page.drawImage(image,{x:0,y:0,width,height:width});
  const input = doc.save();
  for (const [flag,ext] of [["-png","png"],["-tiff","tif"]] as const) {
    const { files } = await compareCommand(input,[flag]);
    const first = Buffer.from(files.get("out-000."+ext)!);
    expect(first).toEqual(Buffer.from(files.get("out-001."+ext)!));
    if (ext === "png") expect(first.includes(Buffer.from("7048597300000b1200000b1201","hex"))).toBe(true);
  }
});

it.each([[],["-png"],["-tiff"],["-list"],["-u","-p","-print-filenames"],["-f","2","-l","2","-min-width","2","-png"],["-min-height","100"],["-f","8"]].map(flags=>({flags})))("preserves retained listing, selection and outputs for $flags",async ({flags})=>{
  const doc=PdfDocument.create();const first=doc.addPage([32,32]),second=doc.addPage([32,32]);const image=doc.embedRgbImage(2,2,new Uint8Array([255,0,0,0,255,0,0,0,255,255,255,255]));
  first.drawImage(image,{x:0,y:0,width:16,height:16});first.drawImage(image,{x:0,y:16,width:32,height:16});second.drawImage(image,{x:0,y:0,width:8,height:8});
  await compareCommand(doc.save(),flags);
});
it.each(["DCTDecode","JPXDecode","JBIG2Decode","CCITTFaxDecode"])("preserves retained native %s payloads and sidecars",async filter=>{
  const {readFileSync}=await import("node:fs"); const {cosDict,cosName,cosNumber,cosStream,dictSet}=await import("@poe-code/pdf-ast");
  const fixture=(name:string)=>new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/${name}`,import.meta.url)));
  const doc=PdfDocument.create();const page=doc.addPage([72,72]);
  const bytes=filter==="DCTDecode"?fixture("jpeg-RGB-0-0-17.jpg"):filter==="JPXDecode"?fixture("rgb-tiled.jp2"):filter==="JBIG2Decode"?fixture("jbig2-symbols.0000"):new Uint8Array([255]);
  const dict=cosDict({Subtype:cosName("Image"),Width:cosNumber(filter==="JBIG2Decode"?64:8),Height:cosNumber(filter==="JBIG2Decode"?32:2),BitsPerComponent:cosNumber(filter==="JBIG2Decode"||filter==="CCITTFaxDecode"?1:8),ColorSpace:cosName(filter==="JBIG2Decode"||filter==="CCITTFaxDecode"?"DeviceGray":"DeviceRGB"),Filter:cosName(filter)});
  if(filter==="JBIG2Decode")dictSet(dict,"DecodeParms",cosDict({JBIG2Globals:doc.cos.allocateObject(cosStream(fixture("jbig2-symbols.sym")))}));
  if(filter==="CCITTFaxDecode")dictSet(dict,"DecodeParms",cosDict({K:cosNumber(-1),Columns:cosNumber(8),Rows:cosNumber(2)}));
  dictSet(page.pageDict,"Resources",cosDict({XObject:cosDict({I:doc.cos.allocateObject(cosStream(dict,bytes))})}));dictSet(page.pageDict,"Contents",doc.cos.allocateObject(cosStream(new TextEncoder().encode("/I Do"))));
  const input=doc.save({encrypt:{revision:3,userPassword:"secret",permissions:{copy:true}}});
  const extension = filter === "DCTDecode" ? "jpg" : filter === "JPXDecode" ? "jp2" : filter === "JBIG2Decode" ? "jb2e" : "ccitt";
  const nativeFlag = filter === "DCTDecode" ? "-j" : filter === "JPXDecode" ? "-jp2" : filter === "JBIG2Decode" ? "-jbig2" : "-ccitt";
  for (const flag of ["-all", nativeFlag]) {
    const { stdout, fs } = await compareCommand(input,[flag,"-p","-print-filenames","-upw","secret"]);
    expect(stdout).toBe(`out-001-000.${extension}\n`);
    expect(await readFuseFile(fs, `/out-001-000.${extension}`)).toEqual(bytes);
    if (filter === "JBIG2Decode") expect(await readFuseFile(fs, "/out-001-000.jb2g")).toEqual(fixture("jbig2-symbols.sym"));
    if (filter === "CCITTFaxDecode") expect(new TextDecoder().decode(await readFuseFile(fs, "/out-001-000.params"))).toBe("-4 -P -X 8 -B -M\n");
  }
  await compareCommand(input,["-list","-upw","secret"]);
  await compareCommand(input,["-png","-upw","secret"]);
});
it.each(["ppm", "png"].flatMap(format => ["cancel", "budget", "write"].map(mode => ({ format, mode }))))("keeps the original $format destination and cleans staging on $mode failure",async ({ format, mode })=>{
  const {bindFileOutputBudget}=await import("safe-bash-contracts/filesystem-output-budget");
  const doc=PdfDocument.create();const page=doc.addPage([256,256]);page.drawImage(doc.embedRgbImage(256,256,new Uint8Array(256*256*3).fill(37)),{x:0,y:0,width:256,height:256});
  const destination = `/out-000.${format}`;
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/tmp");await writeFuseFile(fs, "/in.pdf", doc.save());await writeFuseFile(fs, destination, new TextEncoder().encode("original"));
  const args=createCommandArguments([...(format === "png" ? ["-png"] : []),"in.pdf","out"]),controller=new AbortController(),failure=new Error("stop output");let pending=0,peak=0;const publish=vi.fn();
  const injected=new Proxy(fs,{get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<FuseFileSystem["publish"]>>)=>{const result=await target.publish!(...args);publish();return result;};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const context={command:"pdfimages",args:args.args,argumentValues:args,cwd:"/",env:{},fs:injected,stdin:(async function*(){})(),signal:controller.signal,registerCleanup(){},stdout:{write:async()=>{}},stderr:{write:async()=>{}}};
  bindFileOutputBudget(context,sink=>({async write(bytes){pending+=bytes.length;peak=Math.max(peak,pending);await Promise.resolve();if(mode==="write" || mode==="budget" && pending>100)throw failure;await sink.write(bytes);pending-=bytes.length;if(mode==="cancel")controller.abort(failure);}}));
  await expect(createPdfimagesCommand().execute(context)).rejects.toBe(failure);
  expect(publish).not.toHaveBeenCalled();expect(peak).toBeLessThanOrEqual(65536);expect(await readFuseFile(fs, destination)).toEqual(new TextEncoder().encode("original"));expect(await readFuseDirectory(fs, "/tmp")).toEqual([]);expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf",`out-000.${format}`,"tmp"]);
});
it("validates later image decoders before publishing earlier outputs",async()=>{
  const {cosDict,cosName,cosNumber,cosStream,dictSet}=await import("@poe-code/pdf-ast");
  const doc=PdfDocument.create();const page=doc.addPage([8,8]);page.drawImage(doc.embedRgbImage(1,1,new Uint8Array([255,0,0])),{x:0,y:0,width:8,height:8});
  const bad=doc.addPage([8,8]);dictSet(bad.pageDict,"Resources",cosDict({XObject:cosDict({I:doc.cos.allocateObject(cosStream(cosDict({Subtype:cosName("Image"),Width:cosNumber(1),Height:cosNumber(1),Filter:cosName("JPXDecode")}),new Uint8Array([0])))})}));dictSet(bad.pageDict,"Contents",doc.cos.allocateObject(cosStream(new TextEncoder().encode("/I Do"))));
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/tmp");await writeFuseFile(fs, "/in.pdf", doc.save());const args=createCommandArguments(["in.pdf","out"]);
  await expect(createPdfimagesCommand().execute({command:"pdfimages",args:args.args,argumentValues:args,cwd:"/",env:{},fs:fs,stdin:(async function*(){})(),signal:new AbortController().signal,stdout:{write:async()=>{}},stderr:{write:async()=>{}}})).rejects.toThrow();
  expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf","tmp"]);expect(await readFuseDirectory(fs, "/tmp")).toEqual([]);
});
it("writes the inline fax data and decode parameters reported by Poppler", async () => {
  const { cosStream, dictSet } = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.create(), page = doc.addPage([9, 4]);
  const fax = "2e88e62184a4d70826b0dc004004";
  const draw = `BI /W 9 /H 4 /BPC 1 /CS /G /F [/AHx /CCF] /DP [null << /K -1 /Columns 9 /Rows 4 /BlackIs1 true >>] ID ${fax}> EI`;
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(draw))));
  const { files } = await compareCommand(doc.save(), ["-ccitt"]);
  expect(new TextDecoder().decode(files.get("out-000.params"))).toBe("-4 -P -X 9 -W -M\n");
  expect(Buffer.from(files.get("out-000.ccitt")!).toString("hex")).toBe(fax);
});

it.each([["-png"], ["-list"], ["-u", "-png"]].map(flags => ({ flags })))("extracts painted shared resources through the command: $flags", async ({ flags }) => {
  const { readFileSync } = await import("node:fs");
  await compareCommand(new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-shared-images.pdf", import.meta.url))), flags);
});

it.each([[200, 100], [1, 1], [1, 4], [4, 1]])("honors PDF JPEG dimensions %sx%s in both command paths", async (width, height) => {
  const jpeg = encodeJpeg({ width: 2, height: 2, data: new Uint8Array([255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,0,255]) });
  const doc = PdfDocument.create();
  const image = doc.embedJpg(jpeg);
  const stream = doc.cos.resolve(image.xobjectRef);
  if (stream?.kind !== "stream") throw new Error("Missing image");
  dictSet(stream.dict, "Width", cosNumber(width));
  dictSet(stream.dict, "Height", cosNumber(height));
  doc.addPage([200, 100]).drawImage(image, { x: 0, y: 0, width: 200, height: 100 });
  const input = doc.save();
  const files = new Map([["in.pdf", input]]);
  expect((await runPdfimagesCli(["-png", "in.pdf", "out"], files)).exitCode).toBe(0);
  const bitmap = decodePng(files.get("out-000.png")!);
  expect([bitmap.width, bitmap.height]).toEqual([width, height]);
  const expected = new Uint8Array(width * height * 4).fill(255);
  expected.set(decodeJpegToRgba(jpeg).data.subarray(0, expected.length));
  expect(bitmap.data).toEqual(expected);
  const listing = await runPdfimagesCli(["-list", "in.pdf"], files);
  expect(listing.stdout.trimEnd().split("\n")[2]!.trim().split(/\s+/).slice(3, 5)).toEqual([String(width), String(height)]);
  for (const flags of [["-png"], ["-list"], ["-j"]]) await compareCommand(input, flags);
});

it("uses dictionary dimensions for the checked-in PDF.js JPEG fixture", async () => {
  const { readFileSync } = await import("node:fs");
  const input = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-xobject-image.pdf", import.meta.url)));
  const files = new Map([["in.pdf", input]]);
  expect((await runPdfimagesCli(["-png", "in.pdf", "out"], files)).exitCode).toBe(0);
  const bitmap = decodePng(files.get("out-000.png")!);
  expect([bitmap.width, bitmap.height]).toEqual([200, 100]);
  expect([...bitmap.data.slice(4, 12)]).toEqual(new Array(8).fill(255));
  const listing = await runPdfimagesCli(["-list", "in.pdf"], files);
  expect(listing.stdout.split("\n")[2]).toContain("   1     0 image     200   100  rgb     3   8  jpeg   no         4  0    29    18  580B");
  for (const flags of [["-png"], ["-list"]]) await compareCommand(input, flags);
});

it("extracts numbered soft masks on selected pages in both paths", async () => {
  const doc = PdfDocument.create();
  const image = doc.embedPng(encodePng({width:2,height:2,data:new Uint8Array([255,10,20,128,10,250,30,64,20,30,240,255,255,255,0,0])}));
  for (let page = 0; page < 2; page++) doc.addPage([100,100]).drawImage(image,{x:10,y:10,width:50,height:50});
  const input = doc.save();
  const files = new Map([["in.pdf",input]]);
  const result = await runPdfimagesCli(["-list","-f","2","-l","2","in.pdf"], files);
  // Poppler 26.08.0 reports the parent object ID for both rows.
  expect(result.stdout.split("\n").slice(2)).toEqual([
    "   2     0 image       2     2  rgb     3   8  image  no         5  0     3     3   20B 167%",
    "   2     1 smask       2     2  gray    1   8  image  no         5  0     3     3   12B 300%",
    "",
  ]);
  const extracted = await runPdfimagesCli(["-f","2","-l","2","-p","-png","-print-filenames","in.pdf","out"], files);
  expect(extracted.stdout).toBe("out-002-000.png\nout-002-001.png\n");
  const unique = new Map([["in.pdf",input]]);
  await runPdfimagesCli(["-u","-png","in.pdf","out"], unique);
  expect([...unique.keys()]).toEqual(["in.pdf","out-000.png","out-001.png"]);
  for (const flags of [["-list"],["-png"],["-u","-png"],["-f","2","-l","2","-list"],["-f","2","-l","2","-p","-png","-print-filenames"]]) await compareCommand(input,flags);
});

it.each([false, true])("extracts explicit and color-key masked images without applying transparency (inverted Decode=%s)", async inverted => {
  const { cosArray, cosDict, cosName, cosStream } = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.create();
  const bits = new Uint8Array([0xf0, 0xf0, 0x0f, 0x0f]);
  const mask = doc.cos.allocateObject(cosStream(bits, { compress: false, dict: cosDict({
    Subtype: cosName("Image"), Width: cosNumber(8), Height: cosNumber(4),
    ImageMask: { kind: "boolean", value: true }, BitsPerComponent: cosNumber(1),
    ...(inverted ? { Decode: cosArray([cosNumber(1), cosNumber(0)]) } : {}),
  }) }));
  const rgb = Uint8Array.from({ length: 96 }, (_, i) => {
    const pixel = Math.floor(i / 3);
    return i % 3 === 0 ? pixel % 8 * 36 : i % 3 === 1 ? Math.floor(pixel / 8) * 85 : 128;
  });
  const images = [mask, cosArray([0, 40, 0, 255, 0, 255].map(value => cosNumber(value)))].map(value =>
    doc.cos.allocateObject(cosStream(rgb, { compress: false, dict: cosDict({
      Subtype: cosName("Image"), Width: cosNumber(8), Height: cosNumber(4),
      ColorSpace: cosName("DeviceRGB"), BitsPerComponent: cosNumber(8), Mask: value,
    }) })));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([100, 100]);
    dictSet(page.getResourcesDict(), "XObject", cosDict({ A: images[0]!, B: images[1]! }));
    page.setRawContentStream("q 40 0 0 20 5 40 cm /A Do Q q 40 0 0 20 55 40 cm /B Do Q");
  }
  const input = doc.save();
  const selection = ["-f", "2", "-l", "2"];
  const listing = await compareCommand(input, [...selection, "-list"]);
  const rows = listing.stdout.trimEnd().split("\n").slice(2).map(row => row.trim().split(/\s+/));
  expect(rows.map(row => row.slice(0, 10))).toEqual([
    ["2", "0", "image", "8", "4", "rgb", "3", "8", "image", "no"],
    ["2", "1", "mask", "8", "4", "-", "1", "1", "image", "no"],
    ["2", "2", "image", "8", "4", "rgb", "3", "8", "image", "no"],
  ]);
  expect(rows[1]!.slice(10)).toEqual([String(images[0]!.objectNumber), "0", "14", "14", "4B", "100%"]);
  const pngs = await compareCommand(input, [...selection, "-png", "-p", "-print-filenames"]);
  expect(pngs.stdout).toBe("out-002-000.png\nout-002-001.png\nout-002-002.png\n");
  for (const index of [0, 2]) {
    const png = pngs.files.get(`out-002-00${index}.png`)!;
    expect([...png.subarray(24, 26)]).toEqual([8, 2]);
    const pixels = decodePng(png).data;
    expect(pixels.filter((_, i) => i % 4 !== 3)).toEqual(rgb);
    expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(new Uint8Array(32).fill(255));
  }
  const maskPng = pngs.files.get("out-002-001.png")!;
  expect([...maskPng.subarray(24, 26)]).toEqual([1, 0]);
  expect(decodePng(maskPng).data.filter((_, i) => i % 4 === 0)).toEqual(
    Uint8Array.from({ length: 32 }, (_, i) => bits[Math.floor(i / 8)]! & (128 >> (i % 8)) ? 0 : 255));
  const pnm = await compareCommand(input, [...selection, "-print-filenames"]);
  expect(pnm.stdout).toBe("out-000.ppm\nout-001.pbm\nout-002.ppm\n");
  expect(pnm.files.get("out-001.pbm")).toEqual(new Uint8Array([...new TextEncoder().encode("P4\n8 4\n"), ...bits]));
  for (const index of [0, 2]) expect(pnm.files.get(`out-00${index}.ppm`)).toEqual(new Uint8Array([...new TextEncoder().encode("P6\n8 4\n255\n"), ...rgb]));
  const unique = await compareCommand(input, ["-u", "-png", "-print-filenames"]);
  expect(unique.stdout).toBe("out-000.png\nout-001.png\nout-002.png\n");
});
