import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { verifyNpmReceipt } from "./workflows/verify-npm-receipt.mjs";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));

const archive = "qualified package bytes";
const packed = {
  name: "@poe-platform/safe-fs",
  version: "1.0.28",
  integrity: "sha512-" + createHash("sha512").update(archive).digest("base64"),
};
const receipt = {
  name: packed.name,
  version: packed.version,
  gitHead: "source-commit",
  dist: {
    integrity: packed.integrity,
    tarball: "https://registry.npmjs.org/@poe-platform/safe-fs/-/safe-fs-1.0.28.tgz",
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("waits for the receipt and tarball, then checks uploaded bytes without buffering the archive", async () => {
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(archive.slice(0, 10)));
      controller.enqueue(new TextEncoder().encode(archive.slice(10)));
      controller.close();
    },
  }));
  vi.spyOn(response, "arrayBuffer").mockRejectedValue(new Error("Whole archive buffering is not allowed"));
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetch);
  await expect(verifyNpmReceipt(packed, receipt.gitHead)).resolves.toEqual(receipt);
  expect(setTimeout).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledWith("https://registry.npmjs.org/%40poe-platform%2Fsafe-fs/1.0.28");
});

it.each(["name", "version", "gitHead"])("rejects a mismatched %s", async field => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...receipt, [field]: "other" })));
  await expect(verifyNpmReceipt(packed, receipt.gitHead)).rejects.toThrow();
});

it("rejects a tarball outside the public npm registry", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    ...receipt, dist: { ...receipt.dist, tarball: "https://example.com/package.tgz" },
  })));
  await expect(verifyNpmReceipt(packed, receipt.gitHead)).rejects.toThrow();
});

it("rejects bytes that differ from the qualified package", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(new Response("different archive")));
  await expect(verifyNpmReceipt(packed, receipt.gitHead)).rejects.toThrow("Downloaded npm archive differs");
});

it("reports an accepted upload still awaiting public availability after one hour", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(null, { status: 404 })));
  await expect(verifyNpmReceipt(packed, receipt.gitHead)).rejects.toThrow("after one hour");
  expect(setTimeout).toHaveBeenCalledTimes(360);
  expect(setTimeout).toHaveBeenCalledWith(10_000);
});
