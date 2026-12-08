import { describe, expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { DocumentBudget } from "./budget.js";
import { admitPackingFiles } from "./packing-vfs-admission.js";

async function fixture() {
  const memory = new MemoryFileSystem();
  await memory.mkdir('/tree/nested',{recursive:true});
  await memory.writeFile('/tree/first.xml',new TextEncoder().encode('first'));
  await memory.writeFile('/tree/nested/last.xml',new TextEncoder().encode('last'));
  const visited:string[]=[];
  const filesystem=memory.fuse!,lookup=filesystem.lookup.bind(filesystem);
  filesystem.lookup=async(...args)=>{visited.push(new TextDecoder().decode(args[1]));return lookup(...args);};
  const files = [{ path: "/tree/first.xml", bytes: 5 }, { path: "/tree/nested/last.xml", bytes: 4 }];
  const context = { filesystem, signal: new AbortController().signal, budget: new DocumentBudget() };
  return { memory, visited, files, context };
}

describe("packing VFS admission", () => {
  it("admits every explicitly declared file and canonical ancestor", async () => {
    const { files, context, visited } = await fixture();
    await admitPackingFiles(files, context);
    expect(new Set(visited)).toEqual(new Set(['tree','first.xml','nested','last.xml']));
  });
  it("rejects a later symlink without following its target", async () => {
    const { files, context, memory } = await fixture();
    await memory.unlink(files[1]!.path);
    await memory.symlink(files[0]!.path, files[1]!.path);
    await expect(admitPackingFiles(files, context)).rejects.toMatchObject({ code: "invalid-container" });
  });
  it("rejects a symlink ancestor", async () => {
    const { files, context, memory } = await fixture();
    await memory.rename("/tree/nested", "/elsewhere");
    await memory.symlink("/elsewhere", "/tree/nested");
    await expect(admitPackingFiles(files, context)).rejects.toMatchObject({ code: "invalid-container" });
  });
  it("rejects unsupported file kinds", async () => {
    const { files, context } = await fixture(),lookup=context.filesystem.lookup.bind(context.filesystem);
    context.filesystem.lookup=async(...args)=>{const entry=await lookup(...args);return new TextDecoder().decode(args[1])==='last.xml'?{...entry,attr:{...entry.attr,type:'fifo'}}:entry;};
    await expect(admitPackingFiles(files, context)).rejects.toMatchObject({ code: "invalid-container" });
  });
  it("rejects stale lengths and missing files", async () => {
    const { files, context, memory } = await fixture();
    files[1]!.bytes = 7;
    await expect(admitPackingFiles(files, context)).rejects.toMatchObject({ code: "invalid-container" });
    await memory.unlink(files[1]!.path);
    await expect(admitPackingFiles(files, context)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("observes cancellation during the final file check", async () => {
    const { files, context } = await fixture(), controller = new AbortController();
    const lookup=context.filesystem.lookup.bind(context.filesystem);
    context.filesystem.lookup=async(...args)=>{const entry=await lookup(...args);if(new TextDecoder().decode(args[1])==='last.xml')controller.abort();return entry;};
    await expect(admitPackingFiles(files, { ...context, signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
  });
  it("honors cancellation before VFS admission", async () => {
    const { files, context, visited } = await fixture(), controller = new AbortController();
    controller.abort();
    await expect(admitPackingFiles(files, { ...context, signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
    expect(visited).toEqual([]);
  });
});
