import assert from "node:assert/strict";
import { type FuseFileSystem, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

export async function createFixture() {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", Uint8Array.of(0, 255, 42, 128));
  const calls: string[] = [];
  const state: { attr: FuseStat } = { attr: { type: "file", size: 4n } };
  const lookup = filesystem.lookup.bind(filesystem);
  filesystem.lookup = async function (parent, name, options) {
    assert.equal(this, filesystem);
    calls.push("lookup");
    return { ...await lookup(parent, name, options), attr: state.attr };
  };
  filesystem.getattr = async function () {
    assert.equal(this, filesystem);
    calls.push("getattr");
    return state.attr;
  };
  return { filesystem, calls, state };
}

export async function metadata(view: FuseFileSystem, method: "getattr" | "lookup", options = {}) {
  if (method === "getattr") return view.getattr(view.root, undefined, options);
  const entry = await view.lookup(view.root, Buffer.from("file"), options);
  try { return entry.attr; }
  finally { await view.forget(entry.ino, 1); }
}
