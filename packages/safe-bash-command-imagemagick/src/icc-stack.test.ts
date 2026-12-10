import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {StoredImageStack} from "./stored-stack.js";

it.each(["app1", "photoshop", "icc", "iptc"] as const)("preserves %s bytes after retained frames leave the cache", async name => {
  const signal = new AbortController().signal;
  const fixtureFs1 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs1.destroy());
  const storage = new PagedStorage({fs:(fixtureFs1),cwd:"/",env:{},signal},1);
  try {
    const stack = new StoredImageStack(storage,signal);
    const icc = Uint8Array.of(1,2,3,4);
    for (let index=0;index<40;index++) await stack.push({width:1,height:1,position:0,format:"png",space:"srgb",channels:4,depth:"uchar",density:72,hasAlpha:true,[name]:icc});
    expect((await stack.get(0))![name]).toEqual(icc);
  } finally {await storage.close();}
});
