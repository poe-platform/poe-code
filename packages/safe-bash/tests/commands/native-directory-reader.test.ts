import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { FsError } from "../../src/contracts/errors.js";
import { createDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
const encoder = new TextEncoder();
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  for (const name of ["z", "a", "é", "\ufeffbom"]) await writeFuseFile(fs, `/dir/${name}`, encoder.encode("x"));
  await symlinkFusePath(fs, "/dir", "/alias");
  return fs;
}
const context = (fs: ReturnType<typeof createMemoryFuseFileSystem>, signal = new AbortController().signal) => ({ fs: fs, signal });
test("native directory reader preserves Unicode, leading BOM, aliases and sorting", async () => {
  const fs = await fixture();
  const entries = await createDirectoryReader()(context(fs), "/alias", true);
  assert.deepEqual(entries, ["a", "z", "é", "\ufeffbom"].map(name => ({name,type:"file"})));
});
for (const maximum of [0, 3, 4, Infinity]) test(`native directory entry cap ${maximum}`, async () => {
  const fs = await fixture();
  const reading = createDirectoryReader(maximum)(context(fs), "/dir");
  if (maximum < 4) await assert.rejects(reading, {code:"EFBIG"});
  else assert.equal((await reading).length, 4);
});
test("native ENOTSUP does not fall back to legacy directory methods", async () => {
  const fs = await fixture();
  const core = { ...fs };
  Object.assign(fs, {...core,async readdir(){throw new FsError("ENOTSUP");}});
  await assert.rejects(createDirectoryReader()(context(fs), "/dir"), {code:"ENOTSUP"});
});
test("unrepresentable native names reject and release the directory", async () => {
  const fs = await fixture(), core = { ...fs };
  let released = 0;
  Object.assign(fs, {...core,
    async readdir(){return {entries:[{name:Uint8Array.of(255),type:"file",nextOffset:1n}],eof:true};},
    async releasedir(...args: Parameters<typeof core.releasedir>){released++;await core.releasedir(...args);},
  });
  await assert.rejects(createDirectoryReader()(context(fs),"/dir"),{code:"ENOTSUP"});
  assert.equal(released,1);
});
test("native directory cancellation preserves false and retires acquisitions", async () => {
  const fs=await fixture(),core = { ...fs },controller=new AbortController();
  let opened=0,released=0,lookedUp=0,forgotten=0;
  Object.assign(fs, {...core,
    async lookup(...args:Parameters<typeof core.lookup>){const result=await core.lookup(...args);lookedUp++;return result;},
    async forget(...args:Parameters<typeof core.forget>){await core.forget(...args);forgotten+=args[1];},
    async opendir(...args:Parameters<typeof core.opendir>){opened++;return core.opendir(...args);},
    async readdir(...args:Parameters<typeof core.readdir>){const result=await core.readdir(...args);controller.abort(false);return result;},
    async releasedir(...args:Parameters<typeof core.releasedir>){released++;await core.releasedir(...args);},
  });
  await assert.rejects(createDirectoryReader()(context(fs,controller.signal),"/dir"),error=>error===false);
  assert.equal(opened,1);assert.equal(released,opened);assert.equal(forgotten,lookedUp);
});
for(const type of ["fifo","socket"] as const) test(`native directory entry preserves ${type}`,async()=>{
 const fs=await fixture(),core = { ...fs };
 Object.assign(fs, {...core,async readdir(){return {entries:[{name:encoder.encode("special"),type,nextOffset:1n}],eof:true};}});
 assert.deepEqual(await createDirectoryReader()(context(fs),"/dir"),[{name:"special",type}]);
});
test("bridge directory predicates preserve FIFO and socket types",async()=>{
 const {createNodeFsBridge}=await import("@poe-code/safe-fs/node/filesystem");
 const fs=await fixture(),core={...fs};
 Object.assign(fs,{...core,async readdir(){return {entries:[
  {name:encoder.encode("pipe"),type:"fifo" as const,nextOffset:1n},
  {name:encoder.encode("socket"),type:"socket" as const,nextOffset:2n}
 ],eof:true};}});
 const [pipe,socket]=await createNodeFsBridge(fs).readdir("/dir",{withFileTypes:true});
 assert.ok(pipe);assert.ok(socket);
 assert.equal(pipe.isFIFO(),true);assert.equal(pipe.isSocket(),false);assert.equal(pipe.isFile(),false);
 assert.equal(socket.isSocket(),true);assert.equal(socket.isFIFO(),false);assert.equal(socket.isFile(),false);
});
