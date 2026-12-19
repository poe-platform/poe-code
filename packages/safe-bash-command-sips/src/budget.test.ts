import { expect, test, vi } from "vitest";
import { encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments } from "safe-bash-contracts";
import { createSipsCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  const input = encodeImage({ width: 64, height: 64, data: new Uint8Array(64 * 64 * 4).fill(255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
  const original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/in.png", input);
  await writeFuseFile(fs, "/out.png", original);
  const stdout = { write: vi.fn(async () => {}) };
  const stderr = { write: vi.fn(async () => {}) };
  const context = {
    command: "sips", args: createCommandArguments(["-z", "24", "32", "in.png", "--out", "out.png"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout, stderr,
  };
  return { context, input, original };
}

for (const stop of [1, 25]) test(`propagates owner refusal ${stop} without publishing an image or success output`, async () => {
  const { context, input, original } = await fixture();
  const reason = Object.assign(new Error("owner budget exhausted"), { code: "EACCES" });
  const checkBudget = vi.fn(() => { if (checkBudget.mock.calls.length === stop) throw reason; });
  const read = vi.spyOn(context.fs, "read");
  try {
    await expect(createSipsCommand().execute({ ...context, checkBudget })).rejects.toBe(reason);
    expect(checkBudget).toHaveBeenCalledTimes(stop);
    if (stop === 1) expect(read).not.toHaveBeenCalled();
    else expect(read).toHaveBeenCalled();
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(context.stderr.write).not.toHaveBeenCalled();
    expect(await readFuseFile(context.fs, "/out.png")).toEqual(original);
    expect(await readFuseFile(context.fs, "/in.png")).toEqual(input);
  } finally { read.mockRestore(); await context.fs.destroy(); }
});

test("checks the owner while resizing and preserves the successful image", async () => {
  const { context } = await fixture();
  const checkBudget = vi.fn();
  try {
    expect(await createSipsCommand().execute({ ...context, checkBudget })).toEqual({ exitCode: 0 });
    expect(checkBudget.mock.calls.length).toBeGreaterThan(25);
    expect(readImageMetadata(await readFuseFile(context.fs, "/out.png"))).toMatchObject({ width: 32, height: 24 });
    expect(context.stdout.write).toHaveBeenCalled();
    expect(context.stderr.write).not.toHaveBeenCalled();
  } finally { await context.fs.destroy(); }
});

test("checks the owner between retained pixel writes", async () => {
  const { context, original } = await fixture();
  const reason = new Error("pixel budget exhausted");
  let pixelWrites = 0;
  let checks = 0;
  const originalWrite = PagedStorage.prototype.write;
  const writes = vi.spyOn(PagedStorage.prototype, "write").mockImplementation(async function (this: PagedStorage, ...args) {
    pixelWrites++;
    return originalWrite.apply(this, args);
  });
  try {
    await expect(createSipsCommand().execute({ ...context, checkBudget() {
      checks++;
      if (pixelWrites >= 10) throw reason;
    } })).rejects.toBe(reason);
    expect(pixelWrites).toBe(10);
    expect(checks).toBeGreaterThan(pixelWrites);
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(await readFuseFile(context.fs, "/out.png")).toEqual(original);
  } finally { writes.mockRestore(); await context.fs.destroy(); }
});

test("refuses publication after output chunks are consumed without replacing the destination", async () => {
  const { context, original } = await fixture();
  const reason = new Error("publication budget exhausted");
  let consumed = false;
  const publish = context.fs.publish!.bind(context.fs);
  const publication = vi.spyOn(context.fs, "publish").mockImplementation((parent, name, source, options) => {
    const chunks = (async function* () {
      for await (const chunk of source) { consumed = true; yield chunk; }
    })();
    return publish(parent, name, chunks, options);
  });
  try {
    await expect(createSipsCommand().execute({ ...context, checkBudget() {
      if (consumed) throw reason;
    } })).rejects.toBe(reason);
    expect(consumed).toBe(true);
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(context.stderr.write).not.toHaveBeenCalled();
    expect(await readFuseFile(context.fs, "/out.png")).toEqual(original);
  } finally { publication.mockRestore(); await context.fs.destroy(); }
});

test("keeps the local input ceiling when the owner accepts", async () => {
  const { context, input, original } = await fixture();
  const checkBudget = vi.fn();
  try {
    await expect(createSipsCommand({ limits: { maxInputBytes: input.length - 1 } }).execute({ ...context, checkBudget })).rejects.toThrow("input byte limit");
    expect(checkBudget).toHaveBeenCalled();
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(await readFuseFile(context.fs, "/out.png")).toEqual(original);
  } finally { await context.fs.destroy(); }
});
