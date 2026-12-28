import { expect, it, vi } from "vitest";
import { Volume, createFsFromVolume } from "memfs";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

it("packages the canonical bytes, declarations, and a portable decoder without a raw duplicate", async () => {
  const root = new URL("../", import.meta.url);
  const font = Buffer.from("canonical font fixture");
  const patch = Buffer.from("canonical reconstruction patch");
  const volume = Volume.fromJSON({
    [fileURLToPath(new URL("../pdf-ast-rust/src/fonts/DocumentCjkFallback.ttf", root))]: font,
    [fileURLToPath(new URL("src/index.d.ts", root))]: "public declarations",
    [fileURLToPath(new URL("src/cjk-blocks.js", root))]: "shared blocks",
    [fileURLToPath(new URL("src/cjk-blocks.d.ts", root))]: "block declarations"
  });
  vi.doMock("./cjk-patch.mjs", () => ({ createCjkPatch: async (_blocks: unknown, bytes: Uint8Array) => {
    expect(Buffer.from(bytes)).toEqual(font);
    return patch;
  } }));
  vi.doMock("node:fs", () => ({ default: createFsFromVolume(volume) }));
  vi.doMock("esbuild", () => ({ buildSync: (options: { external: string[]; platform: string; bundle: boolean }) => {
    expect(options.external).toEqual(["./cjk-data.js", "./cjk-blocks.js"]);
    expect(options.platform).toBe("neutral");
    expect(options.bundle).toBe(true);
    return { outputFiles: [{ text: "portable decoder" }] };
  } }));
  try {
    // @ts-expect-error The build helper is JavaScript.
    const { buildFonts } = await import("./build.mjs");
    await buildFonts();
    const text = String(volume.readFileSync(fileURLToPath(new URL("dist/cjk-data.js", root)), "utf8"));
    const data = JSON.parse(text.slice("export default ".length, -2));
    expect(data.length).toBe(font.length);
    expect(data.decodedLength).toBe(patch.length);
    expect(inflateSync(Buffer.from(data.base64, "base64"))).toEqual(patch);
    expect(volume.readFileSync(fileURLToPath(new URL("dist/index.js", root)), "utf8")).toBe("portable decoder");
    expect(volume.readFileSync(fileURLToPath(new URL("dist/index.d.ts", root)), "utf8")).toBe("public declarations");
    expect(volume.readFileSync(fileURLToPath(new URL("dist/cjk-blocks.js", root)), "utf8")).toBe("shared blocks");
    expect(volume.readFileSync(fileURLToPath(new URL("dist/cjk-blocks.d.ts", root)), "utf8")).toBe("block declarations");
    expect(volume.readdirSync(fileURLToPath(new URL("dist", root))).sort()).toEqual(["cjk-blocks.d.ts", "cjk-blocks.js", "cjk-data.js", "index.d.ts", "index.js"]);
  } finally {
    vi.doUnmock("node:fs");
    vi.doUnmock("esbuild");
    vi.doUnmock("./cjk-patch.mjs");
  }
});
