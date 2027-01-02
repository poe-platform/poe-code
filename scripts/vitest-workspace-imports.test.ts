import {readFileSync} from "node:fs";
import path from "node:path";
import {runInNewContext} from "node:vm";
import {createFsFromVolume,Volume} from "memfs";
import ts from "typescript";
import {expect,it} from "vitest";

// Execute the actual config hook with in-memory packages, without loading unrelated aliases.
const config=readFileSync(new URL("../vitest.config.ts",import.meta.url),"utf8");
const syntax=ts.createSourceFile("vitest.config.ts",config,ts.ScriptTarget.ES2022,true);
const declaration=syntax.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==="workspaceImportsPlugin");
if(!declaration)throw new Error("Missing workspace private import resolver");
const runtime=syntax.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>item.name.getText(syntax)==="runtimeTarget"));
if(!runtime)throw new Error("Missing runtime condition resolver");
const compiled=ts.transpileModule(runtime.getText(syntax)+"\n"+declaration.getText(syntax),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(files:Record<string,string>){const volume=Volume.fromJSON(files),fs=createFsFromVolume(volume),hook=runInNewContext(`${compiled}\nworkspaceImportsPlugin()`,{path,fs,__dirname:"/repo"});hook.resolve=(id:string,importer:string,options:{skipSelf:boolean})=>{expect(importer).toBeTruthy();expect(options).toEqual({skipSelf:true});return id;};return hook as {resolveId(specifier:string,importer?:string):string|undefined};}
function manifest(imports:Record<string,unknown>){return JSON.stringify({name:"fixture",imports});}
it("keeps repeated private specifiers scoped to each importing package",()=>{
 const hook=fixture({"/repo/packages/first/package.json":manifest({"#tiny-mcp-spawn":{types:"./src/types.d.ts",workerd:"./dist/spawn.browser.js",default:"./dist/spawn.node.js"}}),"/repo/packages/first/src/spawn.node.ts":"first","/repo/packages/second/package.json":manifest({"#tiny-mcp-spawn":"./src/spawn.node.ts"}),"/repo/packages/second/src/spawn.node.ts":"second"});
 expect(hook.resolveId("#tiny-mcp-spawn","/repo/packages/first/src/nested/index.ts")).toBe("/repo/packages/first/src/spawn.node.ts");
 expect(hook.resolveId("#tiny-mcp-spawn","/repo/packages/second/src/index.ts")).toBe("/repo/packages/second/src/spawn.node.ts");
 expect(hook.resolveId("#tiny-mcp-spawn","/repo/packages/first/src/index.ts?worker_file&type=module")).toBe("/repo/packages/first/src/spawn.node.ts");
});
it("keeps generated runtime targets when only declaration sources exist",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#template":{types:"./src/template-data.d.ts",default:"./dist/template-data.js"}}),"/repo/packages/pkg/src/template-data.d.ts":"export declare const data:string;","/repo/packages/pkg/dist/template-data.js":"export const data='template';"});expect(hook.resolveId("#template","/repo/packages/pkg/src/index.ts")).toBe("/repo/packages/pkg/dist/template-data.js");});
it("keeps built importers in their built runtime even when source files exist", () => {
  const hook = fixture({
    "/repo/packages/pkg/package.json": manifest({"#runtime": "./dist/runtime.js"}),
    "/repo/packages/pkg/src/runtime.ts": "export const state = new WeakMap();",
    "/repo/packages/pkg/dist/runtime.js": "export const state = new WeakMap();"
  });
  for (const importer of ["/repo/packages/pkg/dist/index.js", "/repo/packages/pkg/dist/nested/index.js?worker_file&type=module"])
    expect(hook.resolveId("#runtime", importer)).toBe("/repo/packages/pkg/dist/runtime.js");
  expect(hook.resolveId("#runtime", "/repo/packages/pkg/src/index.ts")).toBe("/repo/packages/pkg/src/runtime.ts");
});
it("resolves nested Node import conditions and skips type and Worker branches",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#runtime":{types:{default:"./src/types.d.ts"},workerd:"./src/worker.ts",browser:"./src/browser.ts",node:{require:"./src/require.cjs",import:"./src/node.ts"},default:"./src/fallback.ts"}})});expect(hook.resolveId("#runtime","/repo/packages/pkg/src/index.ts")).toBe("/repo/packages/pkg/src/node.ts");});
it("preserves condition declaration priority including an early default",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#runtime":{default:"./src/default.ts",node:"./src/node.ts"}})});expect(hook.resolveId("#runtime","/repo/packages/pkg/src/index.ts")).toBe("/repo/packages/pkg/src/default.ts");});
it("stops at the nearest package manifest even when a parent declares the name",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#runtime":"./src/parent.ts"}),"/repo/packages/pkg/src/nested/package.json":manifest({"#other":"./other.ts"})});expect(hook.resolveId("#runtime","/repo/packages/pkg/src/nested/index.ts")).toBeUndefined();expect(hook.resolveId("#other","/repo/packages/pkg/src/nested/index.ts")).toBe("/repo/packages/pkg/src/nested/other.ts");});
it("leaves other specifiers and importers to the normal resolver",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#runtime":"./src/node.ts"}),"/repo/packages-other/pkg/package.json":manifest({"#runtime":"./src/foreign.ts"}),"/repo/package.json":manifest({"#runtime":"./root.ts"})});for(const importer of [undefined,"/repo/src/index.ts","/repo/packages-other/pkg/src/index.ts","/elsewhere/packages/pkg/index.ts"])expect(hook.resolveId("#runtime",importer)).toBeUndefined();for(const name of ["node:fs","./local.js","@poe-code/pipeline"])expect(hook.resolveId(name,"/repo/packages/pkg/src/index.ts")).toBeUndefined();});
it("preserves built mjs targets and maps existing source mjs files",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#native":"./dist/native/loader.mjs","#source":"./dist/source.mjs"}),"/repo/packages/pkg/src/source.mjs":"export default 1;"});expect(hook.resolveId("#native","/repo/packages/pkg/src/index.ts")).toBe("/repo/packages/pkg/dist/native/loader.mjs");expect(hook.resolveId("#source","/repo/packages/pkg/src/index.ts")).toBe("/repo/packages/pkg/src/source.mjs");});
it("defers missing, external, and inactive-condition targets",()=>{const hook=fixture({"/repo/packages/pkg/package.json":manifest({"#external":"some-package","#worker":{workerd:"./dist/worker.js"},"#disabled":null})});for(const name of ["#missing","#external","#worker","#disabled"])expect(hook.resolveId(name,"/repo/packages/pkg/src/index.ts")).toBeUndefined();});
it("loads owner-scoped platform imports through the actual Vite module runner",async()=>{const {FsError}=await import("../packages/safe-fs/src/contracts/errors.js");expect(new FsError("ENOENT").code).toBe("ENOENT");});
it("resolves renamed exports from their declared runtime target", () => {
  const aliases = syntax.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "getPackageAliases");
  if (!aliases) throw new Error("Missing workspace aliases");
  const source = ts.transpileModule(runtime.getText(syntax) + "\n" + aliases.getText(syntax), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const fs = createFsFromVolume(Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ workspaces: ["packages/pkg"] }),
    "/repo/packages/pkg/package.json": JSON.stringify({ name: "pkg", exports: {
      "./legacy/codec": { types: "./dist/codec.d.ts", workerd: "./dist/worker.js", import: "./dist/native/codec.js" }
    } }),
    "/repo/packages/pkg/src/index.ts": "export {};",
    "/repo/packages/pkg/src/native/codec.ts": "export default 1;"
  }));
  const result = runInNewContext(`${source}\ngetPackageAliases()`, { path, fs, __dirname: "/repo" });
  expect(result["pkg/legacy/codec"]).toBe("/repo/packages/pkg/src/native/codec.ts");
  expect(result["@poe-code/pkg/legacy/codec"]).toBe(result["pkg/legacy/codec"]);
  expect(Object.keys(result).indexOf("pkg/legacy/codec")).toBeLessThan(Object.keys(result).indexOf("pkg"));
});

it("resolves root consumer facades without a root bundle or excluded SafeFS workspace", () => {
  const aliases = syntax.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "getPackageAliases");
  if (!aliases) throw new Error("Missing workspace aliases");
  const source = ts.transpileModule(runtime.getText(syntax) + "\n" + aliases.getText(syntax), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const fs = createFsFromVolume(Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ workspaces: ["packages/pkg"], dependencies: {
      "@poe-platform/safe-fs": "1.0.0"
    } }),
    "/repo/node_modules/@poe-platform/safe-bash/package.json": JSON.stringify({ name: "@poe-platform/safe-bash" }),
    "/repo/packages/pkg/package.json": JSON.stringify({ name: "pkg" }),
    "/repo/packages/pkg/src/index.ts": "export {};",
    "/repo/src/config.ts": "export * from '@poe-code/poe-code-config-rust';"
  }));
  const result = runInNewContext(`${source}\ngetPackageAliases()`, { path, fs, __dirname: "/repo" });
  expect(result["poe-code/safe-fs"]).toBe("@poe-platform/safe-fs");
  expect(result["poe-code/config"]).toBe("/repo/src/config.ts");
  expect(result["@poe-code/safe-fs"]).toBe(result["poe-code/safe-fs"]);
  expect(result["safe-bash-contracts"]).toBe("@poe-platform/safe-bash/contracts");
});

it("keeps selected Safe Bash facades importing their installed Contracts runtime", () => {
  const aliases = syntax.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "getPackageAliases");
  if (!aliases) throw new Error("Missing workspace aliases");
  const source = ts.transpileModule(runtime.getText(syntax) + "\n" + aliases.getText(syntax), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const manifest = JSON.stringify({ name: "@poe-platform/safe-bash", exports: {
    "./contracts": { import: "./dist/contracts/index.js" }
  } });
  const fs = createFsFromVolume(Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ workspaces: ["packages/safe-bash"] }),
    "/repo/node_modules/@poe-platform/safe-bash/package.json": manifest,
    "/repo/packages/safe-bash/package.json": manifest,
    "/repo/packages/safe-bash/src/index.ts": "export {};",
    "/repo/packages/safe-bash/src/contracts/index.ts": "export * from 'safe-bash-contracts';"
  }));
  const result = runInNewContext(`${source}\ngetPackageAliases()`, { path, fs, __dirname: "/repo" });
  expect(result["@poe-platform/safe-bash/contracts"]).toBe("/repo/packages/safe-bash/src/contracts/index.ts");
  expect(result["safe-bash-contracts"]).toBeUndefined();
});
