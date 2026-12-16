import { test, expect } from "vitest";
import { createCompressionCodec } from "@poe-code/compression";
import { createGzipCompressionProvider, createStreamCompressionProvider } from "./compression.js";

const signal = new AbortController().signal;
async function gzip(text: string): Promise<Uint8Array> {
  const codec = createCompressionCodec();
  const reader = new codec.CodecReader((async function* () { yield new TextEncoder().encode(text); })(), signal);
  const bytes: number[] = [];
  try { for await (const chunk of codec.codec(reader, { mode: "gzip" }, signal)) bytes.push(...chunk); }
  finally { await reader.close(); }
  return Uint8Array.from(bytes);
}
async function decode(input: Uint8Array): Promise<string> {
  const provider = createGzipCompressionProvider(createCompressionCodec());
  const bytes: number[] = [];
  for await (const chunk of provider.decode((async function* () { yield input; })(), signal)) bytes.push(...chunk);
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

test("office-backed gzip provider decodes empty, concatenated and padded members", async () => {
  expect(await decode(new Uint8Array())).toBe("");
  const a = await gzip("a\n"), b = await gzip("b\n");
  expect(await decode(Uint8Array.from([...a, 0, 0, ...b, 0]))).toBe("a\nb\n");
});

test("gzip provider reports Python corruption and truncation diagnostics", async () => {
  const member = await gzip("a\n");
  await expect(decode(member.subarray(0, member.length - 1))).rejects.toMatchObject({ name: "EOFError" });
  for (const bytes of [Uint8Array.of(1, 2), Uint8Array.from([...member, 0, 1, 2])])
    await expect(decode(bytes)).rejects.toMatchObject({ name: "BadGzipFile", message: "Not a gzipped file (b'\\x01\\x02')" });
  member[member.length - 8]! ^= 1;
  await expect(decode(member)).rejects.toMatchObject({ name: "BadGzipFile", message: "CRC check failed 0xddeaa106 != 0xddeaa107" });
  member[member.length - 8]! ^= 1;
  member[member.length - 4]! ^= 1;
  await expect(decode(member)).rejects.toMatchObject({ name: "BadGzipFile", message: "Incorrect length of data produced" });
});

test("gzip provider preserves falsey source failures and closes owned sources once", async () => {
  for (const failure of [undefined, null, false, 0]) {
    let closed = 0;
    const provider = createGzipCompressionProvider(createCompressionCodec());
    const source = (async function* () { try { yield Uint8Array.of(31); throw failure; } finally { closed++; } })();
    let caught = false, reason: unknown;
    try { for await (const chunk of provider.decode(source, signal)) void chunk; }
    catch (error) { caught = true; reason = error; }
    expect(caught).toBe(true);
    expect(reason).toBe(failure);
    expect(closed).toBe(1);
  }
});

test("gzip provider enforces aggregate member admission before publishing a member", async () => {
  const a = await gzip("a\n"), b = await gzip("b\n");
  const provider = createGzipCompressionProvider(createCompressionCodec());
  const source = (async function* () { yield Uint8Array.from([...a, ...b]); })();
  const output: number[] = [];
  await expect(async () => {
    for await (const chunk of provider.decode(source, signal, { maxArchiveMembers: 1 })) output.push(...chunk);
  }).rejects.toThrow("gzip member budget exceeded");
  expect(new TextDecoder().decode(Uint8Array.from(output))).toBe("a\n");
});

const streams = {
  bzip2: "QlpoOTFBWSZTWUuwrDEAAAldgAAQAAUCICAAKieYACAAIpo2oGMoUwAE047WZwBPkpJo9Cj4u5IpwoSCXYVhiA==",
  xz: "/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAVbmFtZSxzY29yZQpBbGljZSw5NS41CgAAAPk7AzPlL1FxAAEuFlYJVd8ftvN9AQAAAAAEWVo="
};

test.each(["bzip2", "xz"] as const)("%s handles fragmented concatenated streams, truncation and member limits", async format => {
  const member = Buffer.from(streams[format], "base64");
  const provider = createStreamCompressionProvider(createCompressionCodec(), format);
  async function read(bytes: Uint8Array, maxArchiveMembers = Infinity) {
    let output = "", closed = 0;
    const source = (async function* () {
      try { for (const byte of bytes) yield Uint8Array.of(byte); }
      finally { closed++; }
    })();
    let failure: unknown;
    try {
      for await (const chunk of provider.decode(source, signal, { maxArchiveMembers })) output += new TextDecoder().decode(chunk);
    } catch (error) { failure = error; }
    expect(closed).toBe(1);
    return { output, failure };
  }
  const text = "name,score\nAlice,95.5\n";
  expect(await read(Uint8Array.from([...member, ...member]))).toEqual({ output: text.repeat(2), failure: undefined });
  const limited = await read(Uint8Array.from([...member, ...member]), 1);
  expect(limited.output).toBe(text);
  expect(limited.failure).toMatchObject({ status: 78, message: `csvkit: unsupported or unqualified: ${format} member budget exceeded` });
  expect((await read(member.subarray(0, -1))).failure).toMatchObject({ name: "EOFError" });
  expect((await read(new Uint8Array())).failure).toMatchObject({ name: "EOFError" });
  expect(await read(Uint8Array.from([...member, 120, 120]))).toEqual({ output: text, failure: undefined });
});

test.each(["bzip2", "xz"] as const)("%s preserves upstream failure and cancellation identity", async format => {
  const provider = createStreamCompressionProvider(createCompressionCodec(), format);
  for (const reason of [undefined, null, false, 0, new Error("source failure")]) {
    let closed = 0, caught = false;
    const source = (async function* () { try { throw reason; yield new Uint8Array(); } finally { closed++; } })();
    try { for await (const chunk of provider.decode(source, signal)) void chunk; }
    catch (failure) { caught = true; expect(failure).toBe(reason); }
    expect(caught).toBe(true);
    expect(closed).toBe(1);
  }
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const source = (async function* () { controller.abort(reason); yield Buffer.from(streams[format], "base64"); })();
  await expect(async () => { for await (const chunk of provider.decode(source, controller.signal)) void chunk; }).rejects.toBe(reason);
});


test("gzip accepts optional header fields and ignores reserved flags like GzipFile", async () => {
  const member = await gzip("a\n");
  const header = member.slice(0, 10);
  header[3] = 0xfe;
  const framed = Uint8Array.from([...header, 2, 0, 65, 66, 110, 0, 99, 0, 0, 0, ...member.subarray(10)]);
  expect(await decode(framed)).toBe("a\n");
  header[2] = 0;
  await expect(decode(header)).rejects.toMatchObject({ name: "BadGzipFile", message: "Unknown compression method" });
});
