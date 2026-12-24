import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {BackedJson} from "./backed-json.js";
import {convertToOutput} from "./engine.js";

it("renders a Markdown list directly from its retained tree without serializing JSON", async () => {
  const fs = createMemoryFuseFileSystem();
  const chunks = vi.spyOn(BackedJson.prototype, "chunks");
  let output = "";
  try {
    await convertToOutput([{bytes: new TextEncoder().encode("# List\n\n- first\n- *second*\n  - nested\n")}], {from: "markdown", to: "html"}, {
      workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    expect(output).toBe('<h1 id="list">List</h1>\n<ul>\n<li>first</li>\n<li><em>second</em>\n<ul>\n<li>nested</li>\n</ul></li>\n</ul>\n');
    expect(chunks).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {chunks.mockRestore();}
});
