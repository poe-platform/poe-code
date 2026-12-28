import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("keeps the published PDF runtime below 4 MiB compressed by sharing font data", () => {
  const dist = new URL("../dist/", import.meta.url);
  const bytes = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".js") || name.endsWith(".mjs"))
    .reduce((size, name) => size + gzipSync(readFileSync(new URL(name, dist))).length, 0);
  expect(bytes).toBeLessThan(4 * 1024 * 1024);
});
