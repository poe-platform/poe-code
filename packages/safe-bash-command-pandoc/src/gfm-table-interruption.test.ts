import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { convert, convertToOutput } from "./engine.js";

for (const retained of [false, true]) {
  async function render(text: string, from = "gfm") {
    const input = { bytes: new TextEncoder().encode(text) };
    if (!retained) {
      const result = await convert([input], { from, to: "html" }, {});
      if (result.kind !== "text") throw new Error("Expected text");
      return result.text;
    }
    let output = "";
    await convertToOutput([input], { from, to: "html" }, {
      workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384 },
      output: { async write(bytes) { output += new TextDecoder().decode(bytes); }, async close() {}, async abort() {} }
    });
    return output;
  }

  for (const prefix of ["", "> ", "- ", "> - "]) {
    it(`converts a GFM table after paragraph text in ${JSON.stringify(prefix)} (retained=${retained})`, async () => {
      const continuation = prefix.replace("-", " ");
      const text = ["intro", "continued", "| a | b |", "| --- | --- |", "| x | y |"]
        .map((line, index) => (index ? continuation : prefix) + line).join("\n");
      const output = await render(text);
      expect(output).toContain("<table>");
      expect(output).toContain("intro\ncontinued");
      expect(output).toContain("<th>a</th>");
      expect(output).toContain("<td>y</td>");
      if (prefix.includes(">")) expect(output).toContain("<blockquote>");
      if (prefix.includes("-")) expect(output).toContain("<li>");
    });
  }

  it(`keeps Pandoc and disabled pipe-table behavior (retained=${retained})`, async () => {
    const text = "intro\n| a | b |\n| --- | --- |\n| x | y |\n";
    for (const from of ["markdown", "gfm-pipe_tables", "commonmark"]) {
      const output = await render(text, from);
      expect(output).not.toContain("<table>");
      expect(output).toContain("| a | b |");
    }
  });
}
