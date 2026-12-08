import {expect,it} from "vitest";
import {createDeviceFuseFileSystem} from "../src/fs/devices/fuse.js";

it("constructs a standalone device namespace without a backing filesystem", async () => {
  const fs=createDeviceFuseFileSystem();
  const directory=await fs.opendir(fs.root);
  expect((await fs.readdir(fs.root,directory,0n,8)).entries.map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["null","random","urandom","zero"]);
  const entry=await fs.lookup(fs.root,new TextEncoder().encode("zero"));
  const fh=await fs.open(entry.ino,{access:"read",special:"character"});
  expect(await fs.read(entry.ino,fh,0n,7)).toEqual(new Uint8Array(7));
  expect((await fs.getpath!(fs.root)).bytes()).toEqual(new TextEncoder().encode("/"));
  await expect(fs.lookup(fs.root,new TextEncoder().encode("missing"))).rejects.toMatchObject({code:"ENOENT"});
  await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.releasedir(fs.root,directory);await fs.destroy();
});

it("preserves urandom write refusal through native writes and append", async () => {
  const fs=createDeviceFuseFileSystem(), entry=await fs.lookup(fs.root,new TextEncoder().encode("urandom"));
  const fh=await fs.open(entry.ino,{access:"write",special:"character"});
  await expect(fs.write!(entry.ino,fh,0n,new Uint8Array())).rejects.toMatchObject({code:"EPERM"});
  await expect(fs.append!(entry.ino,fh,new Uint8Array([1]))).rejects.toMatchObject({code:"EPERM"});
  await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();
});
