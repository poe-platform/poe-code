import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfRetainedDecodedImage, cosDict, cosName, cosNumber, cosStream, decodePng, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand } from "./index.js";

it("extracts the full fax exactly without staging an RGBA plane", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/opaque-fax/input.pdf", import.meta.url)));
  const expected = new Uint8Array(readFileSync(new URL("./fixtures/opaque-fax/expected.png", import.meta.url)));
  const fs = createMemoryFuseFileSystem({ maxFileBytes: 1_000_000 });
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  let written = 0, read = 0;
  const measured = new Proxy(fs, { get(target, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      written += args[3].length;
      return target.write!(...args);
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      const result = await target.read(...args);
      read += result.length;
      return result;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const args = createCommandArguments(["-png", "in.pdf", "out"]);
  let stderr = "";
  try {
    expect(await createPdfimagesCommand().execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: measured,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    })).toEqual({ exitCode: 0 });
    expect(stderr).toBe("");
    const png = await readFuseFile(fs, "/out-000.png");
    expect(createHash("sha256").update(png).digest("hex")).toBe("c9d709cd8105a233c51a550c7feecd8f4e2b3975a996f67422643b8d4f6d864f");
    const actual = decodePng(png), reference = decodePng(expected);
    expect([actual.width, actual.height]).toEqual([1728, 2200]);
    expect(Buffer.from(actual.data).equals(Buffer.from(reference.data))).toBe(true);
    // Packed fax samples and final PNG still use caller storage. A redundant
    // 15,206,400-byte RGBA plane would exceed either bound by an order of magnitude.
    expect(written).toBeLessThan(2_000_000);
    expect(read).toBeLessThan(2_000_000);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy?.(); }
});

it.each(["cancel", "short", "alpha"])("preserves the destination when opaque rows %s during encoding", async mode => {
  const doc = PdfDocument.create();
  doc.addPage([8, 8]).drawImage(doc.embedRgbImage(8, 8, new Uint8Array(8 * 8 * 3).fill(42)), { x: 0, y: 0, width: 8, height: 8 });
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("original");
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", doc.save());
  await writeFuseFile(fs, "/out-000.png", original);
  const controller = new AbortController(), reason = new Error("stop during PNG encoding");
  const rows = PdfRetainedDecodedImage.prototype.rows;
  const producer = vi.spyOn(PdfRetainedDecodedImage.prototype, "rows").mockImplementation(async function* (this: PdfRetainedDecodedImage) {
    let count = 0;
    for await (const row of rows.call(this)) {
      if (++count === 3) {
        if (mode === "short") return;
        if (mode === "alpha") row[3] = 0;
        if (mode === "cancel") controller.abort(reason);
      }
      yield row;
    }
  });
  const args = createCommandArguments(["-png", "in.pdf", "out"]);
  let stderr = "";
  try {
    const execution = createPdfimagesCommand().execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () {})(), signal: controller.signal,
      stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    });
    if (mode === "cancel") await expect(execution).rejects.toBe(reason);
    else {
      expect(await execution).toEqual({ exitCode: 1 });
      expect(stderr).toContain("PNG opaque input");
    }
    expect(producer).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/out-000.png")).toEqual(original);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { producer.mockRestore(); await fs.destroy?.(); }
});

it.each([1, 2])("preserves embedded JPX alpha or rejects unsupported SMaskInData=%s atomically", async smask => {
  const bytes = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/jpx-alpha/jpx-alpha.jp2", import.meta.url)));
  const doc = PdfDocument.create(), page = doc.addPage([193, 129]);
  const image = doc.cos.allocateObject(cosStream(bytes, { compress: false, dict: cosDict({
    Subtype: cosName("Image"), Width: cosNumber(193), Height: cosNumber(129),
    Filter: cosName("JPXDecode"), SMaskInData: cosNumber(smask),
  }) }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ I: image }));
  page.setRawContentStream("/I Do");
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("original");
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", doc.save());
  await writeFuseFile(fs, "/out-000.png", original);
  const args = createCommandArguments(["-png", "in.pdf", "out"]);
  let stderr = "";
  try {
    const result = await createPdfimagesCommand().execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    });
    const png = await readFuseFile(fs, "/out-000.png");
    if (smask === 2) {
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain("Unsupported JPEG 2000 SMaskInData 2");
      expect(png).toEqual(original);
    } else {
      expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const bitmap = decodePng(png);
      expect([bitmap.width, bitmap.height, png[25]]).toEqual([193, 129, 6]);
      // Independent source pattern: the final JPX component is unassociated alpha.
      const expected = Uint8Array.from({ length: 193 * 129 * 4 }, (_, at) => {
        const x = Math.floor(at / 4) % 193, y = Math.floor(at / (193 * 4));
        return [(x * 13 + y * 3) % 256, (x * 5 + y * 17) % 256, (x * 7 + y * 11) % 256, Math.floor(x * 255 / 192)][at % 4]!;
      });
      expect(Buffer.from(bitmap.data).equals(Buffer.from(expected))).toBe(true);
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy?.(); }
});
