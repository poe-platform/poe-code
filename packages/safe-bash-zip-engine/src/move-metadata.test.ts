import { linkFusePath, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { settings, type Budget } from "safe-bash-io-engine/commands/archive/internal";
import { inspectZipMoveSource, removeZipSources } from "./zip/move.js";
import { ZipScope } from "./zip/safety.js";
import { toByteSource, type FuseEntry } from "safe-bash-contracts";

for (const foreign of [false, true]) test(`ZIP move uses backed ordering and advances only owned revisions (foreign=${foreign})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/deep", {recursive:true});
  await writeFuseFile(fs, "/work/deep/a", new Uint8Array([1]));
  await linkFusePath(fs, "/work/deep/a", "/work/b");
  const core = fs;
  const view = foreign ? { ...core, async unlink(...args: Parameters<NonNullable<typeof core.unlink>>) {
    const receipt = await core.unlink!(...args);
    if (new TextDecoder().decode(args[1]) === "a") await writeFuseFile(fs, "/work/b", new Uint8Array([9]));
    return receipt;
  } } : core;
  const signal = new AbortController().signal;
  const scope = new ZipScope({command:"zip", args:[], cwd:"/", env:{}, fs:view,signal,stdin:toByteSource(""),stdout:{async write(){}},stderr:{async write(){}}}, settings({}));
  const scopes: unknown[] = [];
  const backing = {
    createMap<T>() {
      const values = new Map<string,T>();
      return {async get(key:string) { return values.get(key); }, async set(key:string,value:T) {values.set(key,value);}, async *sortedEntries(): AsyncIterable<[string,T]> {yield* [...values].sort(([a],[b])=>a<b?-1:a>b?1:0);} };
    },
    identityKey(stat:FuseEntry) { let id=scopes.indexOf(stat.ino);if(id<0){id=scopes.length;scopes.push(stat.ino);}return String(id); }
  };
  const paths = ["/work", "/work/b", "/work/deep", "/work/deep/a"];
  const sources = [];
  for (const path of paths) sources.push(await inspectZipMoveSource(scope,path,path));
  let warning = "";
  const budget = {async output(value:string) {warning+=value;}} as Budget;
  await removeZipSources(scope,(async function*(){yield* sources;})(),budget,false,backing);
  if (foreign) {
    assert.match(warning, /error deleting \/work\/b/);
    assert.deepEqual(await readFuseFile(fs, "/work/b"), new Uint8Array([9]));
    await assert.rejects(statFusePath(fs, "/work/deep", { followFinal: false }), {code:"ENOENT"});
  } else {
    assert.equal(warning, "");
    await assert.rejects(statFusePath(fs, "/work", { followFinal: false }), {code:"ENOENT"});
  }
  await scope.close();
});
