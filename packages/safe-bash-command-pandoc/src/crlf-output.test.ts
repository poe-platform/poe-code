import {expect, it, onTestFinished, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {writeDocument} from "./engine.js";

it("preserves Unicode and paragraph endings through the public HTML command fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = new TextEncoder().encode(`<p>${"a".repeat(4095)}🌊é</p><p>${"b".repeat(4094)}é</p>`);
  const outputs: string[] = [];
  for (const eol of ["lf", "crlf"]) {
    const chunks: Uint8Array[] = [], stderr = vi.fn(async () => {});
    expect(await createPandocCommand().execute({
      command: "pandoc", args: ["-f", "html", "-t", "plain", `--eol=${eol}`],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {yield input;})(),
      stdout: {async write(bytes) {chunks.push(bytes);}}, stderr: {write: stderr}
    })).toEqual({exitCode: 0});
    expect(stderr).not.toHaveBeenCalled();
    outputs.push(new TextDecoder().decode(Buffer.concat(chunks)));
  }
  expect(outputs[0]).toContain("🌊é\n\n");
  expect(outputs[1]).toBe(outputs[0]!.replaceAll("\n", "\r\n"));
});

it.each([
  {name: "empty", text: ""},
  {name: "existing CR and CRLF", text: "a\rb\r\nc\n\n"},
  {name: "astral boundaries", text: "a".repeat(4095) + "🌊\n" + "é".repeat(4093) + "🌊\n"},
  {name: "dense newlines", text: "\n".repeat(8193)}
])("preserves serialized $name at the exact encoded output ceiling", async ({text}) => {
  const expected = text.replaceAll("\n", "\r\n"), bytes = new TextEncoder().encode(expected);
  for (const outputBytes of new Set([Math.max(0, bytes.length - 1), bytes.length])) {
    const publish = vi.fn(async () => {});
    const result = writeDocument({blocks: [], metadata: {}, resources: []}, {to: "plain", eol: "crlf"}, {
      writer: {format: "plain", async write() {return {kind: "text", text};}},
      limits: {outputBytes}, output: {publish}
    });
    if (outputBytes < bytes.length) {
      await expect(result).rejects.toMatchObject({code: "E_LIMIT"});
      expect(publish).not.toHaveBeenCalled();
    } else {
      await expect(result).resolves.toMatchObject({kind: "text", text: expected});
      expect(publish).toHaveBeenCalledExactlyOnceWith(bytes, undefined);
    }
  }
});

it("cancels CRLF expansion before publishing any output", async () => {
  const controller = new AbortController(), publish = vi.fn(async () => {});
  let serialized = false;
  await expect(writeDocument({blocks: [], metadata: {}, resources: []}, {to: "plain", eol: "crlf"}, {
    writer: {format: "plain", async write() {serialized = true; return {kind: "text", text: "x\n".repeat(4096)};}},
    signal: controller.signal, yield: async () => {if (serialized) controller.abort();}, output: {publish}
  })).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(serialized).toBe(true);
  expect(publish).not.toHaveBeenCalled();
});

it("keeps the selected writer text when the host changes its result during expansion", async () => {
  const serialized = {kind: "text" as const, text: "a".repeat(8191) + "🌊\n"};
  const expected = serialized.text.replaceAll("\n", "\r\n");
  let returned = false;
  await expect(writeDocument({blocks: [], metadata: {}, resources: []}, {to: "plain", eol: "crlf"}, {
    writer: {format: "plain", async write() {returned = true; return serialized;}},
    yield: async () => {if (returned) serialized.text = "changed";}
  })).resolves.toMatchObject({kind: "text", text: expected});
  expect(serialized.text).toBe("changed");
});

it.each([
  {eol: "lf" as const, references: 0, retainedBytes: 92, work: 30},
  {eol: "crlf" as const, references: 6, retainedBytes: 136, work: 40}
])("preserves exact $eol resource admission for Unicode and existing CRLF", async ({eol, ...ceilings}) => {
  for (const [key, maximum] of Object.entries(ceilings)) {
    for (const limit of new Set([Math.max(0, maximum - 1), maximum])) {
      const result = writeDocument({blocks: [], metadata: {}, resources: []}, {to: "plain", eol}, {
        writer: {format: "plain", async write() {return {kind: "text", text: "A\n🌊B\r\n"};}},
        limits: {[key]: limit}
      });
      if (limit < maximum) await expect(result).rejects.toMatchObject({code: "E_LIMIT", message: expect.stringContaining(key)});
      else await expect(result).resolves.toMatchObject({text: eol === "lf" ? "A\n🌊B\r\n" : "A\r\n🌊B\r\r\n"});
    }
  }
});

it("retires failed CRLF output without closing or retrying the sink", async () => {
  const write = vi.fn(async () => {throw new Error("sink unavailable");});
  const close = vi.fn(async () => {}), abort = vi.fn(async () => {});
  await expect(writeDocument({blocks: [], metadata: {}, resources: []}, {to: "plain", eol: "crlf"}, {
    writer: {format: "plain", async write() {return {kind: "text", text: "x\n".repeat(4096)};}},
    output: {write, close, abort}
  })).rejects.toMatchObject({code: "E_IO"});
  expect(write).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  expect(abort).toHaveBeenCalledOnce();
});
