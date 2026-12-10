import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandRegistry, createCommandArguments, FsError, toByteSource, type ByteSource, type CommandContext, type InvocationCleanup } from "../../src/contracts/index.js";

import { shellValueFromBytes } from "../../src/contracts/value.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { shufCommand } from "../../src/commands/shuf.js";

async function fixture(files: Record<string, Uint8Array> = {}) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  for (const [name, bytes] of Object.entries(files)) await writeFuseFile(memory, `/work/${name}`, bytes);
  return { fs: memory, memory };
}

async function shuffle(args: readonly string[], input: string | Uint8Array = "", overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "shuf", args, cwd: "/work", env: {LC_ALL:"C"}, fs: (await fixture()).fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } }, stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } }, ...overrides };
  const result = await shufCommand().execute(context);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

const modern = JSON.parse(readFileSync(new URL("./shuf-modern.snapshot.json", import.meta.url), "utf8")) as {
  cases: Record<string, { status: number; stdout: string; stderr: string; files?: Record<string, string> }>;
};

// Count validation and random-source admission target modern GNU semantics.
for (const args of [["-n", "1abc"], ["--head-count=0foo"], ["-n", "1 "], ["-n", "18446744073709551616x"]]) test(`shuf rejects trailing count garbage: ${args.join(" ")}`, async () => {
  const result = await shuffle([...args, "-e", "a", "b"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr.toString(), /invalid line count/);
});
for (const args of [["-e", "only_one"], ["-i", "5-5"], ["input"]]) test(`shuf opens random source for one record: ${args.join(" ")}`, async () => {
  const { fs } = await fixture({ input: Buffer.from("one\n") });
  const result = await shuffle([...args, "--random-source=missing"], "", { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr.toString(), "shuf: missing: No such file or directory\n");
});
for (const args of [["input"], ["-e", "one"], ["-i", "5-5"]]) test(`shuf zero count skips random source: ${args.join(" ")}`, async () => {
  const result = await shuffle(["-n0", ...args, "--random-source=missing"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
});
for (const count of ["18446744073709551615", "18446744073709551616"]) test(`shuf accepts an explicit huge count: ${count}`, async () => {
  const result = await shuffle(["-r", "-n", count, "-e"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr.toString(), "shuf: no lines to repeat\n");
  assert.equal((await shuffle(["-r", "-n", count, "-n1", "-e", "one"])).stdout.toString(), "one\n");
});

test("shuf preserves a single unterminated input record", async () => {
  assert.deepEqual(await shuffle([], "hello"), {exitCode:0,stdout:Buffer.from("hello\n"),stderr:Buffer.alloc(0)});
});

test("shuf matches historical byte snapshots with explicit modern GNU overrides with the same random-source bytes", async () => {
  const snapshot = JSON.parse(readFileSync(new URL("./shuf-native.snapshot.json", import.meta.url), "utf8")) as {
    cases: {args:string[];stdin:string;files:Record<string,string>;env:Record<string,string>;expected:{exitCode:number;stdout:string;stderr:string;files:Record<string,string>}}[];
  };
  for (const [index, entry] of snapshot.cases.entries()) {
    const {fs,memory} = await fixture(Object.fromEntries(Object.entries(entry.files).map(([name,bytes]) => [name,Buffer.from(bytes,"base64")])));
    const expected = modern.cases[`native:${index}`] ?? { ...entry.expected, status: entry.expected.exitCode };
    assert.deepEqual(await shuffle(entry.args,Buffer.from(entry.stdin,"base64"),{fs,env:{LC_ALL:"C",...entry.env}}), {
      exitCode:expected.status,stdout:Buffer.from(expected.stdout,"base64"),stderr:Buffer.from(expected.stderr,"base64"),
    }, `case ${index}: ${JSON.stringify(entry.args)}`);
    for(const [name,bytes] of Object.entries(entry.expected.files)) assert.deepEqual(Buffer.from(await readFuseFile(memory, `/work/${name}`)),Buffer.from(bytes,"base64"),`case ${index} file ${name}`);
  }
});

test("shuf accepts UTF-8 argument bytes beyond 65536", async () => {
  const result = await shuffle(["-e", "€".repeat(22000)]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "€".repeat(22000) + "\n");
});

test("shuf admits raw argv by its owned bytes, not replacement-character display size", async () => {
  const bytes = new Uint8Array(30000).fill(255);
  const argumentValues = createCommandArguments(["-e", shellValueFromBytes(bytes)]);
  const result = await shuffle(argumentValues.args, "", { argumentValues });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat([bytes, Buffer.from("\n")]), stderr: Buffer.alloc(0) });
});

test("shuf preserves immutable raw echo arguments and rejects lossy filename aliases", async () => {
  const carrier = createCommandArguments(["-e", shellValueFromBytes(Uint8Array.of(255,128))]);
  assert.deepEqual((await shuffle(carrier.args, "", { argumentValues: carrier })).stdout, Buffer.from([255,128,10]));
  const invalid = createCommandArguments([shellValueFromBytes(Uint8Array.of(255))]);
  const {fs} = await fixture({"�":Buffer.from("must not read")});
  assert.equal((await shuffle(invalid.args,"",{fs,argumentValues:invalid})).exitCode,1);
});

test("shuf copies reused input and random-source buffers before advancement or retirement", async () => {
  const storage = Buffer.alloc(2);
  const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
    try { for (const text of ["a\n","b\n","c\n"]) { storage.write(text); yield storage; } }
    finally { storage.fill(255); }
  } };
  const {fs} = await fixture({rng:Buffer.alloc(64)});
  assert.deepEqual((await shuffle(["--random-source=rng"],"",{fs,stdin})).stdout,Buffer.from("a\nb\nc\n"));
});

test("shuf cleanup waits for a retained read that outlives cancellation", async () => {
  const {fs} = await fixture({input:Buffer.from("a\n")});
  let start!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const released = new Promise<void>(resolve => { finish = resolve; });
  let closed = 0, readFinished = false;
  fs.read = async () => { start(); await released; readFinished = true; return Buffer.from("a\n"); };
  const release = fs.release;
  fs.release = async (...args) => { assert.equal(readFinished,true,"retained handle closed before its admitted read settled"); closed++; await release(...args); };
  const controller = new AbortController();
  let cleanup: InvocationCleanup | undefined;
  const pending = shuffle(["input"],"",{fs,signal:controller.signal,registerCleanup(handler) { cleanup = handler; }});
  let settled = false;
  const observed = pending.then(() => { settled = true; return "resolved"; }, reason => { settled = true; return reason; });
  await started;
  controller.abort(false);
  const drain = cleanup!();
  await new Promise<void>(resolve => setImmediate(resolve));
  const earlySettlement = settled;
  finish();
  assert.equal(await observed,false);
  await drain;
  assert.equal(earlySettlement,false,"execution settled before retained read cleanup");
  assert.equal(closed,1);
});

for (const reason of [false, 0, "", null]) test(`shuf preserves falsey cancellation ${String(reason)} during retained acquisition`, async () => {
  const {fs} = await fixture({input:Buffer.from("a\n")});
  let start!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  const controller = new AbortController();
  let cleanup: InvocationCleanup | undefined, closed = 0;
  const open = fs.open, close = fs.release, getattr = fs.getattr;
  fs.open = async (...args) => { assert.ok(cleanup); const handle = await open(...args); start(); await release; return handle; };
  fs.getattr = async (...args) => { if (args[1] !== undefined) throw new Error("stat after cancellation"); return getattr(...args); };
  fs.read = async () => { throw new Error("read after cancellation"); };
  fs.release = async (...args) => { closed++; await close(...args); };
  const pending = shuffle(["input"],"",{fs,signal:controller.signal,registerCleanup(handler) {cleanup=handler;}});
  const observed = pending.then(() => "resolved", error => error);
  await started; controller.abort(reason); finish();
  assert.equal(await observed,reason);
  await cleanup!(); await cleanup!();
  assert.equal(closed,1);
});

test("shuf samples large ranges without allocating the full cardinality", async () => {
  for (const args of [["-i0-1048576", "-n1"], ["-i1-18446744073709551615", "-n1"], ["-i1-18446744073709551615", "-r", "-n1"]]) {
    const { fs } = await fixture({ rng: Buffer.alloc(32) });
    const result = await shuffle([...args, "--random-source=rng"], "", { fs });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), args[0] === "-i0-1048576" ? "0\n" : "1\n");
  }
});

test("shuf accepts more than 4096 empty producer chunks and retires once", async () => {
  let closed = 0;
  const result = await shuffle([], "", { stdin: { async *[Symbol.asyncIterator]() {
    try {
      for (let index = 0; index < 4097; index++) yield new Uint8Array();
      yield Buffer.from("a\n");
    } finally { closed++; }
  } } });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "a\n");
  assert.equal(closed, 1);
});

test("shuf writes complete output through native positional writes", async () => {
  const { fs, memory } = await fixture();
  delete fs.append;
  const result = await shuffle(["-e", "a", "-o", "result"], "", { fs });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(Buffer.from(await readFuseFile(memory, "/work/result")).toString(), "a\n");
});

test("shuf keeps sampling after more than 4096 rejected random draws", async () => {
  const entropy = new Uint8Array(4098).fill(255);
  entropy[4097] = 0;
  const { fs } = await fixture({ rng: entropy });
  const result = await shuffle(["-i0-2", "-n1", "--random-source=rng"], "", { fs });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "0\n");
});

test("shuf opens the random source before reservoir reads, while zero-count file bypass skips it", async () => {
  const {fs}=await fixture(); let reads=0;
  const stdin:ByteSource={ [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { reads++; throw new FsError("EIO"); } }; } };
  for(const args of [["-n0","missing"],["-n1"]]) {
    const result=await shuffle([...args,"--random-source=missing"],"",{fs,stdin});
    assert.equal(result.stderr.toString(), args[0] === "-n0" ? "" : "shuf: missing: No such file or directory\n");
  }
  assert.equal(reads,0);
});

test("shuf preserves primary falsey input failure over secondary retirement failure", async () => {
  const reported:unknown[]=[];
  const result=await shuffle([],"",{stdin:{[Symbol.asyncIterator]() {return {
    async next():Promise<IteratorResult<Uint8Array>> {throw false;},
    async return():Promise<IteratorResult<Uint8Array>> {throw new Error("secondary");},
  };}},onInternalError(error) {reported.push(error);}});
  assert.equal(result.exitCode,1); assert.deepEqual(reported,[false]);
  assert.equal(result.stderr.toString(), "shuf: internal error\n");
});

test("shuf uses the invocation-local seeded PRNG once and preserves permutations", async context => {
  let calls=0;
  context.mock.method(crypto,"getRandomValues",(state:Uint32Array) => {state.set([++calls,123456789,362436069,521288629]);return state;});
  const expected=Array.from({length:31},(_value,index)=>String(index));
  const permutations=new Set<string>();
  for(let trial=0;trial<20;trial++) {
    const result=await shuffle(["-i0-30"]);
    assert.equal(result.exitCode,0);
    assert.deepEqual(result.stdout.toString().trim().split("\n").sort(),[...expected].sort());
    permutations.add(result.stdout.toString());
  }
  assert.equal(calls,20); assert.ok(permutations.size>10);
});

test("shuf random-source exhaustive single-byte choices are exactly balanced", async () => {
  const histogram=[0,0,0,0];
  for(let byte=0;byte<256;byte++) {
    const {fs}=await fixture({rng:Uint8Array.of(byte)});
    const result=await shuffle(["-i0-3","-n1","--random-source=rng"],"",{fs});
    assert.equal(result.exitCode,0);
    histogram[Number(result.stdout.toString())]!++;
  }
  assert.deepEqual(histogram,[64,64,64,64]);
});

test("shuf can be explicitly composed through Shell without global registration", async () => {
  const shell=new Shell({fs:(await fixture()).fs,commands:new CommandRegistry([shufCommand()])});
  try { const result=await shell.exec("shuf -e hello"); assert.deepEqual([result.exitCode,result.stdout,result.stderr],[0,"hello\n",""]); }
  finally {await shell.dispose();}
});

interface NativeCase {
  name: string;
  args: string[];
  stdin: string;
  files: Record<string, string>;
  links: Record<string, string>;
  locale: string;
  stdinKind: string;
  expected: { status: number; stdout: string; stderr: string; files: Record<string, string>; stdinRemaining: string | null };
}

const independent = JSON.parse(readFileSync(new URL("./shuf-independent.snapshot.json", import.meta.url), "utf8")) as { cases: NativeCase[] };
const zeroRange = JSON.parse(readFileSync(new URL("./shuf-zero-range.snapshot.json", import.meta.url), "utf8")) as { cases: NativeCase[] };
for (const entry of [...independent.cases, ...zeroRange.cases]) test(`shuf native compatibility: ${entry.name}`, async () => {
  const key = independent.cases.includes(entry) ? `independent:${independent.cases.indexOf(entry)}` : `zero-range:${zeroRange.cases.indexOf(entry)}`;
  const expected = modern.cases[key] ?? entry.expected;
  for (const chunkSize of [1, 65536]) {
    const { fs, memory } = await fixture(Object.fromEntries(Object.entries(entry.files).map(([name, bytes]) => [name, Buffer.from(bytes, "base64")])));
    for (const [name, target] of Object.entries(entry.links)) await linkFusePath(memory, `/work/${target}`, `/work/${name}`);
    const input = Buffer.from(entry.stdin, "base64");
    let position = 0;
    const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
      if (entry.stdinKind === "directory") throw new FsError("EISDIR");
      while (position < input.length) {
        const bytes = Buffer.from(input.subarray(position, position + chunkSize));
        position += bytes.length;
        yield bytes;
      }
    } };
    const stdinInput: CommandContext["stdinInput"] = entry.stdinKind === "file" ? {
      stat: { type: "file", size: BigInt(input.length), mode: 0, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n },
      get position() { return position; },
      async read(maximum) {
        if (position === input.length) return { done: true, value: undefined };
        const bytes = Buffer.from(input.subarray(position, position + maximum));
        position += bytes.length;
        return { done: false, value: bytes };
      },
      async seek(offset) { position = offset; },
    } : undefined;
    const argumentValues = createCommandArguments(entry.args.map(bytes => shellValueFromBytes(Buffer.from(bytes, "base64"))));
    const actual = await shuffle(argumentValues.args, "", { fs, stdin, ...(stdinInput ? { stdinInput } : {}), argumentValues, env: { LC_ALL: entry.locale } });
    assert.deepEqual(actual, { exitCode: expected.status, stdout: Buffer.from(expected.stdout, "base64"), stderr: Buffer.from(expected.stderr, "base64") }, `producer chunk size ${chunkSize}`);
    for (const [name, bytes] of Object.entries({ ...entry.expected.files, ...("files" in expected ? expected.files : {}) })) assert.deepEqual(Buffer.from(await readFuseFile(memory, `/work/${name}`)), Buffer.from(bytes as string, "base64"));
    if (zeroRange.cases.includes(entry)) assert.deepEqual((await readFuseDirectory(memory, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), Object.keys(entry.expected.files).sort());
    if (entry.name.startsWith("zero-")) assert.equal(entry.stdinKind === "directory" ? null : input.subarray(position).toString("base64"), entry.expected.stdinRemaining);
  }
});

test("shuf zero selections allocate no cardinality-sized permutation storage", async context => {
  const allocations: number[] = [];
  context.mock.method(globalThis, "Uint32Array", new Proxy(Uint32Array, {
    construct(target, args, constructor) {
      allocations.push(args[0] ?? 0);
      assert.equal(args[0] ?? 0, 0, "zero selection must not allocate positive-length permutation storage");
      return Reflect.construct(target, args, constructor);
    },
  }));
  for (const args of [["-i0-1048575", "-n0"], ["-i1-18446744073709551615", "-n0"], ["-e", "a", "b", "-n0"]]) {
    assert.deepEqual(await shuffle(args), { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
  }
  assert.ok(allocations.every(length => length === 0));
});

for (const profile of [
  { args: [], status: 0, opens: 0, seeds: 0, closes: 0 },
  { args: ["--random-source=missing"], status: 0, opens: 0, seeds: 0, closes: 0 },
  { args: ["-r"], status: 0, opens: 0, seeds: 1, closes: 0 },
  { args: ["-r", "--random-source=missing"], status: 1, opens: 0, seeds: 0, closes: 0 },
  { args: ["-r", "--random-source=rng"], status: 0, opens: 1, seeds: 0, closes: 1 },
]) test(`shuf large zero-count range preserves entropy and reader admission: ${profile.args.join(" ")}`, async context => {
  const { fs } = await fixture({ rng: new Uint8Array() });
  const originalOpen = fs.open, originalRelease = fs.release;
  let opens = 0, reads = 0, closes = 0;
  fs.open = async (...args) => { opens++; return originalOpen(...args); };
  fs.read = async () => { reads++; throw new Error("zero count consumed random bytes"); };
  fs.release = async (...args) => { closes++; await originalRelease(...args); };
  const entropy = context.mock.method(crypto, "getRandomValues", (state: Uint32Array) => { state.fill(1); return state; });
  const result = await shuffle(["-i1-18446744073709551615", "-n0", ...profile.args], "", { fs });
  assert.equal(result.exitCode, profile.status);
  assert.deepEqual(result.stdout, Buffer.alloc(0));
  assert.deepEqual(result.stderr, profile.status === 0 ? Buffer.alloc(0) : Buffer.from("shuf: missing: No such file or directory\n"));
  assert.deepEqual({ opens, reads, closes, seeds: entropy.mock.callCount() }, { opens: profile.opens, reads: 0, closes: profile.closes, seeds: profile.seeds });
});

const diagnostics = JSON.parse(readFileSync(new URL("./shuf-diagnostics.snapshot.json", import.meta.url), "utf8")) as {
  results: { args: string[]; expected: { status: number; stdout: string; stderr: string } }[];
};
for (const [index, entry] of diagnostics.results.entries()) test(`shuf native diagnostic ${JSON.stringify(entry.args)}`, async () => {
  const expected = modern.cases[`diagnostics:${index}`] ?? entry.expected;
  assert.deepEqual(await shuffle(entry.args), { exitCode: expected.status, stdout: Buffer.from(expected.stdout, "base64"), stderr: Buffer.from(expected.stderr, "base64") });
});

for (const [args, expected] of [
  [["-e"], ""], [["-e", "only"], "only\n"], [["-e", "-n0", "--random-source=missing"], ""],
  [["-i7-7"], "7\n"], [["-i2-1"], ""], [["-i7-9", "-n0"], ""],
] as const) test(`shuf skips zero-bound entropy admission ${args.join(" ")}`, async context => {
  const entropy = context.mock.method(crypto, "getRandomValues", () => { throw new Error("unexpected entropy acquisition"); });
  assert.deepEqual(await shuffle(args), { exitCode: 0, stdout: Buffer.from(expected), stderr: Buffer.alloc(0) });
  assert.equal(entropy.mock.callCount(), 0);
});

for (const reason of [false, 0, "", null, undefined, NaN]) test(`shuf retains primary ${String(reason)} when final cleanup fails`, async () => {
  const { fs } = await fixture({ rng: Uint8Array.of(0), input: Buffer.from("a\nb\n") });
  let randomInode: FuseInode | undefined;
  const lookup = fs.lookup, release = fs.release;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    if (Buffer.from(args[1]).toString() === "rng") randomInode = entry.ino;
    return entry;
  };
  fs.release = async (...args) => { await release(...args); if (args[0] === randomInode) throw new Error("secondary cleanup"); };
  const reported: unknown[] = [];
  const result = await shuffle(["input", "--random-source=rng"], "", { fs, stdout: { async write() { throw reason; } }, onInternalError(error) { reported.push(error); } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(reported, [reason]);
});

test("shuf surfaces sole final cleanup failure without replacing it", async () => {
  const { fs } = await fixture({ rng: Uint8Array.of(0) });
  const release = fs.release;
  fs.release = async (...args) => { await release(...args); throw false; };
  const result = await shuffle(["-e", "a", "b", "--random-source=rng"], "", { fs }).then(() => "unexpected success", reason => reason);
  assert.equal(result, false);
});

test("shuf matches byte-exact native C and UTF-8 quoting across raw argv", async () => {
  const snapshot = JSON.parse(readFileSync(new URL("./shuf-quoting.snapshot.json", import.meta.url), "utf8")) as {
    cases: { sourceIndex: number; args: string[]; stdin: string; raw: boolean; env: Record<string, string>; expected: { exitCode: number; stdout: string; stderr: string } }[];
  };
  for (const entry of snapshot.cases) {
    const argumentValues = createCommandArguments(entry.args.map(text => entry.raw ? shellValueFromBytes(Buffer.from(text, "latin1")) : text));
    assert.deepEqual(await shuffle(argumentValues.args, Buffer.from(entry.stdin, "base64"), { argumentValues, env: { LC_ALL: "C", ...entry.env } }), {
      exitCode: entry.expected.exitCode, stdout: Buffer.from(entry.expected.stdout, "base64"), stderr: Buffer.from(entry.expected.stderr, "base64"),
    }, `native case ${entry.sourceIndex}`);
  }
});

for (const snapshotName of ["shuf-quote-pairs.snapshot.json", "shuf-ascii-quoting.snapshot.json"]) {
  const quotePairs = JSON.parse(readFileSync(new URL(`./${snapshotName}`, import.meta.url), "utf8")) as { cases: NativeCase[] };
  for (const locale of ["C", "C.UTF-8"]) test(`shuf gnulib quote compatibility in ${locale}: ${snapshotName}`, async () => {
    for (const entry of quotePairs.cases.filter(entry => entry.locale === locale)) {
      for (const chunkSize of [1, 65536]) {
        const { fs, memory } = await fixture(Object.fromEntries(Object.entries(entry.files).map(([name, bytes]) => [name, Buffer.from(bytes, "base64")])));
        const argumentValues = createCommandArguments(entry.args.map(bytes => shellValueFromBytes(Buffer.from(bytes, "base64"))));
        const input = Buffer.from(entry.stdin, "base64");
        const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < input.length; offset += chunkSize) yield Buffer.from(input.subarray(offset, offset + chunkSize));
        } };
        assert.deepEqual(await shuffle(argumentValues.args, "", { fs, stdin, argumentValues, env: { LC_ALL: locale } }), {
          exitCode: entry.expected.status, stdout: Buffer.from(entry.expected.stdout, "base64"), stderr: Buffer.from(entry.expected.stderr, "base64"),
        }, `${entry.name}, producer chunk size ${chunkSize}`);
        for (const [name, bytes] of Object.entries(entry.expected.files)) assert.deepEqual(Buffer.from(await readFuseFile(memory, `/work/${name}`)), Buffer.from(bytes, "base64"));
        assert.deepEqual((await readFuseDirectory(memory, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), Object.keys(entry.files).sort(), "no extra output files");
      }
    }
  });
}

for (const phase of ["lookup", "open", "reentrant-open", "getattr", "read"] as const) {
  for (const input of ["ordinary", "random"] as const) {
    for (const rejects of phase === "lookup" ? [false, true] : [false]) {
      test(`shuf public cancellation drains native ${phase}: ${input}, rejects ${rejects}`, async () => {
        const { fs } = await fixture({file: Buffer.from("a\nb\n"), rng: Buffer.alloc(16)});
        const controller = new AbortController();
        let enter!: () => void, release!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        const released = new Promise<void>(resolve => { release = resolve; });
        let opens = 0, handleStats = 0, reads = 0, closes = 0, settled = false, disposed = false;
        let cleanup: InvocationCleanup | undefined;
        let cleanupStarted = false, cleanupSettled = false, sameCleanup = true;
        const cleanups: InvocationCleanup[] = [];
        let closedCleanups = 0, closingAll: Promise<void> | undefined;
        const lookup = fs.lookup, open = fs.open, getattr = fs.getattr, read = fs.read, close = fs.release;
        fs.lookup = async (...args) => {
          if (phase === "lookup" && ["file", "rng"].includes(Buffer.from(args[1]).toString())) {
            enter(); await released;
            if (rejects) throw false;
            return lookup(args[0], args[1]);
          }
          return lookup(...args);
        };
        fs.open = async (...args) => {
          opens++;
          const handle = await open(...args);
          if (phase === "open" || phase === "reentrant-open") {
            if (phase === "reentrant-open") { controller.abort(false); sameCleanup = cleanup!() === cleanup!(); }
            enter(); await released;
          }
          return handle;
        };
        fs.getattr = async (...args) => {
          if (args[1] !== undefined) {
            handleStats++;
            if (phase === "getattr") { enter(); await released; return getattr(args[0], args[1]); }
          }
          return getattr(...args);
        };
        fs.read = async (...args) => { reads++; if (phase === "read") { enter(); await released; return Buffer.from("a\nb\n"); } return read(...args); };
        fs.release = async (...args) => { closes++; await close(...args); };
        const definition = shufCommand();
        const command = { ...definition, execute(context: CommandContext) {
          return definition.execute({ ...context, registerCleanup(handler) {
            cleanups.push(handler);
            cleanup = () => closingAll ??= Promise.all(cleanups.map(close => close())).then(() => {});
            context.registerCleanup?.(() => {
              cleanupStarted = true;
              const closing = handler();
              void Promise.resolve(closing).finally(() => { cleanupSettled = ++closedCleanups === cleanups.length; }).catch(() => {});
              return closing;
            });
          } });
        } };
        const shell = new Shell({ fs, cwd: "/work", commands: new CommandRegistry([command]) });
        const execution = shell.exec(input === "ordinary" ? "shuf file" : "shuf -e a b --random-source=rng", { signal: controller.signal })
          .then(result => { settled = true; return { result }; }, error => { settled = true; return { error }; });
        await entered;
        controller.abort(false);
        const disposing = shell.dispose().then(() => { disposed = true; });
        for (let turn = 0; turn < 3; turn++) await new Promise<void>(resolve => setImmediate(resolve));
        const beforeRelease = { closes, settled, disposed, cleanupStarted, cleanupSettled };
        release();
        const outcome = await execution;
        await disposing;
        assert.ok("error" in outcome);
        assert.equal(outcome.error, false);
        assert.deepEqual(beforeRelease, {closes: 0, settled: false, disposed: false, cleanupStarted: true, cleanupSettled: false});
        assert.equal(opens, phase === "lookup" ? 0 : 1);
        assert.equal(closes, phase === "lookup" ? 0 : 1);
        assert.equal(handleStats, phase === "getattr" ? 1 : phase === "read" ? 2 : 0);
        assert.equal(reads, phase === "read" ? 1 : 0);
        assert.equal(sameCleanup, true);
        assert.equal(cleanup!(), cleanup!(), "cleanup keeps its completion identity");
        await cleanup!();
        assert.equal(closes, phase === "lookup" ? 0 : 1);
      });
    }
  }
}

for (const input of ["ordinary", "random"]) test(`shuf closes reader admission during reentrant metadata cleanup: ${input}`, async () => {
  const { fs } = await fixture({file: Buffer.from("a\nb\n"), rng: Buffer.alloc(16)});
  let cleanup: InvocationCleanup | undefined;
  let closing: void | Promise<void> | undefined;
  let opens = 0;
  const lookup = fs.lookup;
  fs.lookup = async (...args) => {
    if (["file", "rng"].includes(Buffer.from(args[1]).toString())) closing = cleanup!();
    return lookup(...args);
  };
  fs.open = async () => { opens++; throw new Error("opened after owner cleanup"); };
  const outcome = await shuffle(input === "ordinary" ? ["file"] : ["-e", "a", "b", "--random-source=rng"], "", {
    fs, registerCleanup(handler) { cleanup = handler; },
  }).then(result => ({ result }), error => ({ error }));
  await closing;
  assert.equal(opens, 0);
  assert.ok("error" in outcome || outcome.result.exitCode !== 0);
  assert.equal(cleanup!(), cleanup!());
});
