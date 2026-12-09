import {beforeEach,afterEach,expect,it,vi,onTestFinished} from "vitest";
import path from "node:path";
import {createFsBridge, createMemoryFuseFileSystem, type FuseFileSystem} from "@poe-code/safe-fs/core";
import {fsCodec} from "./modules/fs-codec.js";
import * as platform from "#safe-js-platform";
import {run} from "./run.js";
import * as sourceFiles from "./modules/source-files.js";
vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal<typeof import("./platform/node.js")>(),
  hostFs: {realpath: vi.fn()},
  openHostSourceFileSystem: vi.fn()
}));
let fs: ReturnType<typeof createFsBridge>;
let core: FuseFileSystem;
let directory: string;
let grant: string;
beforeEach(async () => {
  vi.clearAllMocks();
  const memory = createMemoryFuseFileSystem();
  fs = createFsBridge((memory), {codec: fsCodec});
  core = memory;
  vi.mocked(platform.hostFs.realpath).mockRejectedValue(new Error("legacy host realpath"));
  vi.mocked(platform.openHostSourceFileSystem).mockResolvedValue(core);
  directory = "/source-run";
  grant = path.join(directory, "grant");
  await fs.mkdir(grant, {recursive: true});
});
afterEach(async () => {await core.destroy(); vi.restoreAllMocks();});
it("uses a canonical entry identity for a rooted self import",async()=>{
  const source="import './entry.js';mark();export const value=1";
  const mark=vi.fn();
  await fs.writeFile(path.join(grant, "entry.js"), source);
  const alias = path.join(directory, "alias");
  await fs.symlink(grant, alias);
  expect(await run(source,{sourceType:"module",sourceRoot:alias,filename:path.join(alias, "entry.js"),bindings:{mark}}))
    .toMatchObject({ok:true,returnValue:{value:1}});
  expect(mark).toHaveBeenCalledTimes(1);
});
it("resolves relative files from the granted root when no filename is supplied",async()=>{
  await fs.writeFile(path.join(grant, "dep.js"), "export const x=7");
  expect(await run("export {x} from './dep.js'",{sourceType:"module",sourceRoot:grant}))
    .toMatchObject({ok:true,returnValue:{x:7}});
});

it.each(["success", "execution", "entry"] as const)("disposes its source resolver after %s", async outcome => {
  await fs.writeFile(path.join(grant, "entry.js"), "export const value = 1;");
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
  await fs.writeFile(path.join(grant, "entry.js"), "export const value = 1;");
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
