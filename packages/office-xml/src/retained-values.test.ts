import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { sha256 } from "safe-bash-checksum-engine/sha256";
import { digest } from "./retained-values.js";

afterEach(() => vi.restoreAllMocks());

it("hashes multiple retained streams without changing their bytes", async () => {
  const bytes = Uint8Array.from({ length: 131073 }, (_, index) => index * 197 & 255);
  const original = bytes.slice();
  async function* first() { yield bytes.subarray(0, 65); yield new Uint8Array(); }
  async function* second() { yield bytes.subarray(65); }
  expect(await digest(first(), second())).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(bytes).toEqual(original);
  expect(await digest()).toBe(createHash("sha256").digest("hex"));
});

it("releases the shared Rust hash when a retained stream fails", async () => {
  const created = vi.spyOn(sha256, "create");
  const failure = new Error("source failed");
  async function* source() { yield new Uint8Array([1, 2, 3]); throw failure; }
  await expect(digest(source())).rejects.toBe(failure);
  expect(created).toHaveBeenCalledOnce();
  expect(() => created.mock.results[0]!.value.update(new Uint8Array())).toThrow("finalized or destroyed");
});
