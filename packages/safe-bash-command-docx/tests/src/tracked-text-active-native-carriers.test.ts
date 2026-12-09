import { prepareNativeModelScript } from "../../../safe-bash-docx-engine/tests/fixtures/native-model.js";
import { Volume } from "memfs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import * as api from "../../../safe-bash-docx-engine/src/index.js";
import { textContext, textFixture } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { readPackage } from "../../../safe-bash-docx-engine/tests/assertions.js";

let native: Awaited<ReturnType<Awaited<ReturnType<typeof prepareNativeModelScript>>>> | undefined;
beforeAll(async () => {
  const startNative = await prepareNativeModelScript(`const input=new Uint8Array(Buffer.from(request.input,'base64')),memory=Volume.fromJSON({'/output':''}),sink={async write(bytes){memory.appendFileSync('/output',bytes);}},limits=request.limits,signal=new AbortController().signal,budget=()=>new api.DocumentBudget({xmlDepth:8192,retainedBytes:2**31,work:2**31},signal),context={limits,signal,budget:budget(),encoding:{order:'input',compression:'store'},stdout:sink},arguments_={find:'Coast',with:'Shore',all:true,trackChanges:true,author:'',timestamp:'2026-01-02T03:04:06Z'},ops={version:1,operations:[{operation:'text.replace',arguments:arguments_}]};
try{if(request.route==='sdk')await api.replaceDocumentText(input,{...arguments_,output:'-'},context);else if(request.route==='sdk-batch')await api.executeDocumentBatch(input,ops,{output:'-'},context);else{const fs=createMemoryFuseFileSystem();await writeFuseFile(fs,'/input',input);const shell=new Shell({fs}).use(docxCommands({engine:api.createDocxInspectionCommandEngine({limits,documentLimits:{xmlDepth:8192,retainedBytes:2**31,work:2**31}})}));try{const command=request.route==='cli'?"docx text replace /input --find Coast --with Shore --all --track-changes --author '' --timestamp 2026-01-02T03:04:06Z --output /output --json":'docx batch /input --ops-json '+JSON.stringify(JSON.stringify(ops))+' --output /output --json';const result=await shell.exec(command);if(result.exitCode!==0){const failure=new Error(result.stdout+result.stderr);failure.code=JSON.parse(result.stdout).errors[0].code;throw failure;}memory.writeFileSync('/output',await readFuseFile(fs,'/output'));if(Buffer.compare(Buffer.from(await readFuseFile(fs,'/input')),Buffer.from(input)))throw new Error('Input changed');}finally{try{await shell.dispose();}finally{await fs.destroy();}}}
const output=new Uint8Array(memory.readFileSync('/output')),original=await api.extractDocumentText(output,{limits,signal,budget:budget()},{view:'original'}),final=await api.extractDocumentText(output,{limits,signal,budget:budget()});console.log(JSON.stringify({ok:true,output:Buffer.from(output).toString('base64'),original:original.text,final:final.text}));}catch(error){console.log(JSON.stringify({ok:false,error:String(error),code:error.code??null,stack:error.stack,outputBytes:memory.statSync('/output').size}));}`,
    `import {Volume} from 'memfs';import * as api from 'safe-bash-command-docx/sdk';import {Shell} from '@poe-platform/safe-bash';import {createMemoryFuseFileSystem,readFuseFile,writeFuseFile} from '@poe-code/safe-fs/core';import {docxCommands} from '@poe-platform/safe-bash/commands/docx';`);
  native = await startNative();
});
afterEach(async () => {
  if (native) expect(JSON.parse(await native.run({ cleanup: true }, new AbortController().signal))).toEqual({ cleaned: true });
});
afterAll(async () => { await native?.dispose(); });

for (const strict of [false, true]) for (const route of ["sdk", "sdk-batch", "cli", "cli-batch"]) for (const carrier of ["choice", "fallback", "process"]) for (const level of ["paragraph", "run"])
it(`tracked replacement edits active native text through MCE carriers; strict=${strict}; route=${route}; carrier=${carrier}; level=${level}`, async ({ signal }) => {
  const word = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const selected = level === "paragraph" ? '<w:r><w:rPr><w:b/></w:rPr><w:t>Coast</w:t></w:r>' : '<w:t>Coast</w:t>';
  const inactive = level === "paragraph" ? '<w:r><w:t>Inactive</w:t></w:r>' : '<w:t>Inactive</w:t>';
  const retained = carrier === "choice" ? '<mc:Fallback>' + inactive + '</mc:Fallback>' : carrier === "fallback" ? '<mc:Choice Requires="f">' + inactive + '</mc:Choice>' : '<f:opaque>' + inactive + '</f:opaque>';
  const wrapped = carrier === "choice" ? '<mc:AlternateContent><mc:Choice Requires="w">' + selected + '</mc:Choice>' + retained + '</mc:AlternateContent>' : carrier === "fallback" ? '<mc:AlternateContent>' + retained + '<mc:Fallback>' + selected + '</mc:Fallback></mc:AlternateContent>' : '<f:pass>' + selected + '</f:pass>' + retained;
  const content = '<w:p xmlns:f="urn:original:tracked-active-carrier" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="f" mc:ProcessContent="f:pass">' + (level === "run" ? '<w:r><w:rPr><w:b/></w:rPr>' + wrapped + '</w:r>' : wrapped) + '</w:p>';
  const memory = Volume.fromJSON({ "/input": "" }), limits = { ...textContext.limits, maxArchiveBytes: 524288, maxEntryBytes: 262144, maxTotalBytes: 524288 };
  const parts = readPackage(await textFixture('<w:p><w:r><w:t>Coast</w:t></w:r></w:p>', {}, strict));
  parts.set("word/document.xml", new TextEncoder().encode('<w:document xmlns:w="' + word + '"><w:body>' + content + '</w:body></w:document>'));
  await api.writeArchive({ comment: new Uint8Array(), members: [...parts].map(([name, bytes]) => ({ name, bytes, directory: false, modified: new Date("1980-01-01T00:00:00Z") })) }, { async write(bytes) { memory.appendFileSync("/input", bytes); } }, { order: "input", compression: "store" }, { ...textContext, limits });
  const fixture = { input: new Uint8Array(memory.readFileSync("/input") as Buffer) };
  const original = (await api.extractDocumentText(fixture.input, { ...textContext, limits, budget: new api.DocumentBudget({ xmlDepth: 8192, retainedBytes: 2 ** 31, work: 2 ** 31 }) })).text;
  const result = await native!.run({ input: Buffer.from(fixture.input).toString("base64"), limits, route }, signal);
  const response = JSON.parse(result) as { ok: boolean; output: string; original: string; final: string; error?: string; stack?: string };
  expect(response, response.stack ?? response.error).toMatchObject({ ok: true, original, final: original.replace("Coast", "Shore") });
  const before = readPackage(fixture.input), after = readPackage(new Uint8Array(Buffer.from(response.output, "base64")));
  expect([...after.keys()]).toEqual([...before.keys()]);
  for (const [name, bytes] of before) if (name !== "word/document.xml") expect(after.get(name), name).toEqual(bytes);
  expect(new Uint8Array(memory.readFileSync("/input") as Buffer)).toEqual(fixture.input);
  const source = new TextDecoder().decode(after.get("word/document.xml"));
  expect(source).toContain(retained);
});
