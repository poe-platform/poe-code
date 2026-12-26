import {beforeEach,afterEach,expect,it,vi,onTestFinished} from "vitest";
import path from "node:path";
import {mkdirFusePath, writeFuseFile, symlinkFusePath, createMemoryFuseFileSystem, type FuseFileSystem} from "@poe-platform/safe-fs/core";
import * as platform from "#safe-js-platform";
import {run} from "./run.js";
import * as sourceFiles from "./modules/source-files.js";
vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal<typeof import("./platform/node.js")>(),
  openHostSourceFileSystem: vi.fn()
}));
let core: FuseFileSystem;
let directory: string;
let grant: string;
beforeEach(async () => {
  vi.clearAllMocks();
  const memory = createMemoryFuseFileSystem();
  core = memory;
  vi.mocked(platform.openHostSourceFileSystem).mockResolvedValue(core);
  directory = "/source-run";
  grant = path.join(directory, "grant");
  await mkdirFusePath(core, grant, {recursive: true});
});
afterEach(async () => {await core.destroy(); vi.restoreAllMocks();});
it("uses a canonical entry identity for a rooted self import",async()=>{
  const source="import './entry.js';mark();export const value=1";
  const mark=vi.fn();
  await writeFuseFile(core, path.join(grant, "entry.js"), new TextEncoder().encode(source));
  const alias = path.join(directory, "alias");
  await symlinkFusePath(core, grant, alias);
  expect(await run(source,{sourceType:"module",sourceRoot:alias,filename:path.join(alias, "entry.js"),bindings:{mark}}))
    .toMatchObject({ok:true,returnValue:{value:1}});
  expect(mark).toHaveBeenCalledTimes(1);
});
it("resolves relative files from the granted root when no filename is supplied",async()=>{
  await writeFuseFile(core, path.join(grant, "dep.js"), new TextEncoder().encode("export const x=7"));
  expect(await run("export {x} from './dep.js'",{sourceType:"module",sourceRoot:grant}))
    .toMatchObject({ok:true,returnValue:{x:7}});
});

it.each(["success", "execution", "entry"] as const)("disposes its source resolver after %s", async outcome => {
  await writeFuseFile(core, path.join(grant, "entry.js"), new TextEncoder().encode("export const value = 1;"));
  const factory = sourceFiles.createRootedSourceResolver;
  let dispose!: ReturnType<typeof vi.fn>;
  const spy = vi.spyOn(sourceFiles, "createRootedSourceResolver").mockImplementationOnce(async (...args) => {
    const resolver = await factory(...args);
    dispose = vi.spyOn(resolver, "dispose");
    return resolver;
  });
  onTestFinished(() => spy.mockRestore());
  const execution = run(outcome === "execution" ? "throw new Error('execution failed');" : "export const value = 1;", {
    sourceType: "module", sourceRoot: grant, filename: outcome === "entry" ? path.join(directory, "outside.js") : path.join(grant, "entry.js")
  });
  if (outcome === "entry") await expect(execution).rejects.toThrow("inside its granted root");
  else if (outcome === "execution") await expect(execution).rejects.toThrow("execution failed");
  else expect((await execution).ok).toBe(true);
  expect(dispose).toHaveBeenCalledOnce();
});

it.each(["success", "execution", "entry"] as const)("preserves the %s outcome when owned source disposal fails", async outcome => {
  await writeFuseFile(core, path.join(grant, "entry.js"), new TextEncoder().encode("export const value = 1;"));
  const factory = sourceFiles.createRootedSourceResolver;
  const failure = new Error("source disposal failed");
  const spy = vi.spyOn(sourceFiles, "createRootedSourceResolver").mockImplementationOnce(async (...args) => {
    const resolver = await factory(...args);
    const dispose = resolver.dispose;
    resolver.dispose = async () => {await dispose(); throw failure;};
    return resolver;
  });
  onTestFinished(() => spy.mockRestore());
  const execution = run(outcome === "execution" ? "throw new Error('execution failed');" : "export const value = 1;", {
    sourceType: "module", sourceRoot: grant, filename: outcome === "entry" ? path.join(directory, "outside.js") : path.join(grant, "entry.js")
  });
  if (outcome === "success") await expect(execution).rejects.toBe(failure);
  else if (outcome === "entry") await expect(execution).rejects.toThrow("inside its granted root");
  else await expect(execution).rejects.toThrow("execution failed");
});

it("waits for owned disposal after an ordinary execution failure", async () => {
  const factory = sourceFiles.createRootedSourceResolver;
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => {enter = resolve;});
  const gate = new Promise<void>(resolve => {release = resolve;});
  const spy = vi.spyOn(sourceFiles, "createRootedSourceResolver").mockImplementationOnce(async (...args) => {
    const resolver = await factory(...args);
    const dispose = resolver.dispose;
    resolver.dispose = async () => {enter(); await gate; await dispose();};
    return resolver;
  });
  onTestFinished(() => {release(); spy.mockRestore();});
  let settled = false;
  const execution = run("throw new Error('execution failed');", {sourceType: "module", sourceRoot: grant})
    .then(value => {settled = true; return value;}, error => {settled = true; return error;});
  await entered;
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(settled).toBe(false);
  release();
  expect(await execution).toMatchObject({message: "execution failed"});
});

it("uses the saved module grammar when restoring with a source root", async () => {
  const {dump} = await import("./dump.js");
  const {restore} = await import("./restore.js");
  const {declareHostOperation} = await import("./interp/host-bridge.js");
  await writeFuseFile(core, path.join(grant, "dep.js"), new TextEncoder().encode('export const value = 7;'));
  const source = 'import {wait} from "host"; await wait(); const dep = await import("./dep.js"); export const value = dep.value;';
  let ready!: () => void;
  const started = new Promise<void>(resolve => {ready = resolve;});
  let finish!: () => void;
  const original = run(source, {sourceType: "module", sourceRoot: grant,
    modules: {host: {wait: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve; ready();}), "re-issue")}}});
  let checkpoint: string;
  try {await started; checkpoint = await dump(original);}
  finally {finish?.(); expect(await original).toMatchObject({ok: true, returnValue: {value: 7}});}
  // Each opened host filesystem is owned and closed by its source resolver.
  core = createMemoryFuseFileSystem();
  vi.mocked(platform.openHostSourceFileSystem).mockResolvedValue(core);
  await mkdirFusePath(core, grant, {recursive: true});
  await writeFuseFile(core, path.join(grant, "dep.js"), new TextEncoder().encode('export const value = 7;'));
  expect(await run(source, {sourceRoot: grant, snapshot: restore(JSON.parse(checkpoint), {source}),
    modules: {host: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {value: 7}});
});
