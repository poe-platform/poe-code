import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createReadMarkdown } from "./read-markdown.js";
import { createReadSection } from "./read-section.js";
import { scanMarkdown } from "./scan.js";

// Exercise the current shared parser instead of resolving the package's built exports.
vi.mock("toolcraft-design/terminal-markdown/parser", () =>
  import("../../../toolcraft-design/src/terminal-markdown/parser.js")
);

describe("lazy blockquote sections", () => {
  it("does not index CommonMark 0.31.2 example 93 as a root heading", () => {
    expect(scanMarkdown("> foo\nbar\n===\n")).toEqual([]);
  });

  it("preserves frontmatter, numbering, fences, and Unicode section bytes", async () => {
    const prefix = "---\r\ntitle: café\r\n---\r\n# 🌍\r\n\r\n";
    const parent = "## Parent é\r\n> quoted 🌍\r\ncontinué\r\n===\r\n\r\n";
    const child = "### Child\r\n```md\r\n> foo\r\nbar\r\n===\r\n```\r\n";
    const next = "## Next\r\nbody\r\n";
    const source = prefix + parent + child + next;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/quotes.md", new TextEncoder().encode(source));
    const dependencies = { fs, cwd: "/" };

    await expect(createReadMarkdown(dependencies)({ file: "quotes.md" })).resolves.toEqual({
      file: "quotes.md",
      frontmatter: { title: "café" },
      sections: [
        { depth: 1, title: "🌍", number: null },
        { depth: 2, title: "Parent é", number: "1" },
        { depth: 3, title: "Child", number: "1.1" },
        { depth: 2, title: "Next", number: "2" }
      ]
    });

    const readSection = createReadSection(dependencies);
    await expect(readSection({ file: "quotes.md", section: "1" }))
      .resolves.toMatchObject({ markdown: parent + child });
    await expect(readSection({ file: "quotes.md", section: "Parent é", includeChildren: false }))
      .resolves.toMatchObject({ markdown: parent });
    await expect(readSection({ file: "quotes.md", section: "1.1" }))
      .resolves.toMatchObject({ markdown: child });
    await expect(readSection({ file: "quotes.md", section: "2" }))
      .resolves.toMatchObject({ markdown: next });

    const sections = scanMarkdown(source);
    expect(sections[1]?.headingStart).toBe(Buffer.byteLength(prefix));
    expect(sections[1]?.bodyEnd).toBe(Buffer.byteLength(prefix + parent + child));
  });
});
