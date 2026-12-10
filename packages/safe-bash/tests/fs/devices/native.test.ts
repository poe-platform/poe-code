import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import test from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createDeviceFuseFileSystem } from "../../../src/fs/devices/index.js";

interface ArchivedText {
  readonly sha256: string;
  readonly raw: string;
}

interface Capture extends ArchivedText {
  readonly id: string;
  readonly source: { readonly sha256: string; readonly text: string };
}

interface Reference {
  readonly format: number;
  readonly profile: string;
  readonly captures: readonly Capture[];
  readonly historical: {
    readonly originalTest: { readonly sha256: string; readonly source: string };
    readonly taps: readonly ArchivedText[];
    readonly retrospectiveTapAuthentication: ArchivedText;
    readonly executionBinding: string;
    readonly reclassification: string;
  };
}

interface Receipt {
  readonly records: readonly Record<string, unknown>[];
  readonly pre?: { readonly source: { readonly sha256: string } };
  readonly post?: { readonly source: { readonly sha256: string } };
  readonly sourceBefore?: { readonly sha256: string };
  readonly sourceAfter?: { readonly sha256: string };
}

const fixturePath = new URL("./native-reference.json", import.meta.url);
const fixtureHandle = openSync(fixturePath, constants.O_RDONLY | constants.O_NOFOLLOW);
let fixtureBytes: Buffer;
try {
  const metadata = fstatSync(fixtureHandle);
  assert.ok(metadata.isFile());
  assert.ok(metadata.size > 0 && metadata.size <= 512 * 1024);
  fixtureBytes = Buffer.alloc(metadata.size);
  let offset = 0;
  while (offset < fixtureBytes.length) {
    const count = readSync(fixtureHandle, fixtureBytes, offset, fixtureBytes.length - offset, offset);
    assert.ok(count > 0, "Truncated immutable native reference");
    offset += count;
  }
  assert.equal(fstatSync(fixtureHandle).size, metadata.size);
} finally { closeSync(fixtureHandle); }
assert.equal(createHash("sha256").update(fixtureBytes).digest("hex"), "a1aedcc6aaf493964a9379e8a0f340f4b224f6b1c12d9eb86446428139c2ae80");
const reference = JSON.parse(fixtureBytes.toString("utf8")) as Reference;
assert.equal(reference.format, 1);
const receipts = new Map<string, Receipt>();
for (const capture of reference.captures) {
  assert.ok(!receipts.has(capture.id));
  assert.equal(createHash("sha256").update(capture.raw).digest("hex"), capture.sha256);
  assert.equal(createHash("sha256").update(capture.source.text).digest("hex"), capture.source.sha256);
  const receipt = JSON.parse(capture.raw) as Receipt;
  assert.equal(receipt.pre?.source.sha256 ?? receipt.sourceBefore?.sha256, capture.source.sha256);
  assert.equal(receipt.post?.source.sha256 ?? receipt.sourceAfter?.sha256, capture.source.sha256);
  assert.ok(Array.isArray(receipt.records) && receipt.records.length <= 200);
  receipts.set(capture.id, receipt);
}
assert.deepEqual([...receipts.keys()], ["A", "B", "C", "D", "E", "F"]);

function record(capture: string, fields: Record<string, string | number>): Record<string, unknown> {
  const candidates = receipts.get(capture)!.records.filter(row => Object.entries(fields).every(([key, value]) => row[key] === value));
  assert.equal(candidates.length, 1, `Missing or ambiguous ${capture} native record: ${JSON.stringify(fields)}`);
  return candidates[0]!;
}

function number(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  assert.ok(typeof value === "number" && Number.isSafeInteger(value), `Invalid numeric native field ${key}`);
  return value;
}

test("frozen Darwin native references preserve source/TAP provenance without claiming the old execution binding", () => {
  const history = reference.historical;
  assert.equal(history.originalTest.sha256, "d1c0ef3e12f925f7da65312fd4ef4566dee914dbba63e0764f70edd742bb9593");
  assert.equal(createHash("sha256").update(history.originalTest.source).digest("hex"), history.originalTest.sha256);
  for (const archived of [...history.taps, history.retrospectiveTapAuthentication]) {
    assert.equal(createHash("sha256").update(archived.raw).digest("hex"), archived.sha256);
  }
  assert.ok(history.executionBinding.includes("No such connection is inferred"));
  assert.ok(history.reclassification.includes("diagnostic only"));
  const summary = record("F", { operation: "summary" });
  assert.equal(summary.opened, 4);
  assert.equal(summary.closed, 4);
  assert.equal(summary.readCalls, 4);
  assert.equal(summary.requestedBytes, 1024);
  assert.equal(summary.malformedCalls, 5);
  assert.equal(summary.deviceWriteCalls, 0);
});

const names=["null","zero","random","urandom"] as const;
for(const name of names){
  test(`frozen Darwin ${name} native inode metadata, access and read256`,async()=>{
    const fs=createDeviceFuseFileSystem(),node=`/dev/${name}`,entry=await fs.lookup(fs.root,new TextEncoder().encode(name));
    const identity=record("F",{operation:"identity",node}),read=record("F",{operation:"read",node});
    assert.equal(entry.attr.type,"character");assert.equal(entry.attr.mode,number(identity,"mode"));assert.equal(entry.attr.size,BigInt(number(identity,"size")));
    await fs.access(entry.ino,6);const fh=await fs.open(entry.ino,{special:"character",access:"readwrite"});
    try{const bytes=await fs.read(entry.ino,fh,0n,number(read,"requested"));assert.equal(bytes.length,number(read,"returned"));if(name==="null"||name==="zero")assert.deepEqual(bytes,new Uint8Array(bytes.length));}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
  for(const append of [false,true])test(`frozen Darwin ${name} native ${append?"append":"write"} one-byte outcome`,async()=>{
    const capture=name==="null"||name==="zero"?"B":"C",profile=append?"append":"plain";
    const observed=record(capture,{device:name,profile,operation:capture==="B"?"write-1":"write"});
    const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,new TextEncoder().encode(name)),fh=await fs.open(entry.ino,{special:"character",access:"write"});
    try{const operation=()=>append?fs.append!(entry.ino,fh,new Uint8Array([0])).then(result=>result.count):fs.write!(entry.ino,fh,0n,new Uint8Array([0]));if(number(observed,"errno")===0)assert.equal(await operation(),number(observed,capture==="B"?"result":"returned"));else await assert.rejects(operation(),{code:"EPERM"});}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
  for(const access of ["read","write"] as const)test(`frozen Darwin ${name} native ${access} zero-byte errors`,async()=>{
    const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,new TextEncoder().encode(name)),fh=await fs.open(entry.ino,{special:"character",access}),errors=record("D",{operation:"constants"});
    try{for(const operation of ["read","write"] as const){const observed=record("D",{device:name,profile:access==="read"?"zero-readonly":"zero-writeonly",operation:`${operation}-zero`});const run=()=>operation==="read"?fs.read(entry.ino,fh,0n,0).then(bytes=>bytes.length):fs.write!(entry.ino,fh,0n,new Uint8Array());if(number(observed,"errno")===0)assert.equal(await run(),number(observed,"returned"));else await assert.rejects(run(),{code:observed.errno===errors.EBADF?"EBADF":"EPERM"});}}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
  for(const requested of [65536,65537,262144])test(`frozen Darwin ${name} ${requested} bytes through bounded native reads`,async()=>{
    const observed=record("E",{operation:"read",node:`/dev/${name}`,requested,offset:-1});
    const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,new TextEncoder().encode(name)),fh=await fs.open(entry.ino,{special:"character"});let total=0;
    try{while(total<requested){const bytes=await fs.read(entry.ino,fh,BigInt(total),requested-total);assert.ok(bytes.length<=requested-total);if(!bytes.length)break;total+=bytes.length;}assert.equal(total,number(observed,"returned"));}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
}
for(const suffix of ["null/","zero/.","random/child","urandom/../null","virtual-bash-absent-device/../null"])test(`frozen Darwin malformed native path: ${suffix}`,async()=>{
  const observed=record("F",{operation:"malformed-lstat",path:`/dev/${suffix}`}),errors=record("F",{operation:"constants"}),code=observed.errno===errors.ENOTDIR?"ENOTDIR":"ENOENT";
  assert.equal(observed.returned,-1);const fs=createDeviceFuseFileSystem();try{await assert.rejects(statFusePath(fs,`/${suffix}`),{code});}finally{await fs.destroy();}
});
