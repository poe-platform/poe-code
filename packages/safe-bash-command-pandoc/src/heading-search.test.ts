import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {BackedTextSet} from "./backed-text-set.js";
import {convertToOutput} from "./engine.js";

it("does not restart the identifier search for each repeated heading", async () => {
  const count = 40;
  const has = vi.spyOn(BackedTextSet.prototype, "has");
  let output = "";
  try {
    await convertToOutput([{bytes: new TextEncoder().encode("# café 😀\n\n".repeat(count))}], {from: "markdown", to: "json"}, {
      workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/"},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    const identifiers = JSON.parse(output).blocks.map((block: {c: [number, [string]]}) => block.c[1][0]);
    expect(identifiers).toEqual(Array.from({length: count}, (_, i) => i ? `café--${i}` : "café-"));
    expect(has.mock.calls.length).toBeLessThan(count * 6);
  } finally {has.mockRestore();}
});
