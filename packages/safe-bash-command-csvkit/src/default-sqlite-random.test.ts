import {afterEach, expect, it, vi} from "vitest";
import {createDefaultSqliteDatabaseProvider} from "./default-sqlite.js";
import {createSqliteDatabaseProvider} from "./sqlite.js";

vi.mock("@sqlite.org/sqlite-wasm", () => ({default: async () => ({})}));
vi.mock("./sqlite.js", () => ({createSqliteDatabaseProvider: vi.fn()}));

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  {name: "ArrayBuffer", buffer: new ArrayBuffer(12)},
  {name: "SharedArrayBuffer", buffer: new SharedArrayBuffer(12)}
])("fills only the requested SQLite random range with $name backing", async ({buffer}) => {
  const bytes = new Uint8Array(buffer).fill(99);
  const stopped = new Error("random callback exercised");
  const random = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(target => {
    expect(target.buffer).toBeInstanceOf(ArrayBuffer);
    expect(target.byteLength).toBe(4);
    new Uint8Array(target.buffer, target.byteOffset, target.byteLength).fill(7);
    return target;
  });
  vi.mocked(createSqliteDatabaseProvider).mockImplementation(options => {
    options.random(bytes.subarray(3, 7));
    throw stopped;
  });

  const provider = createDefaultSqliteDatabaseProvider({now: () => 0});
  await expect(provider.connect("sqlite://", {}, new AbortController().signal)).rejects.toBe(stopped);
  expect(random).toHaveBeenCalledOnce();
  expect([...bytes]).toEqual([99, 99, 99, 7, 7, 7, 7, 99, 99, 99, 99, 99]);
});
