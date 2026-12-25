import { UserError } from "toolcraft";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile, dirname } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it, onTestFinished } from "vitest";
import nestedFixture from "../testing/fixtures/nested.md";
import fencedCodeFixture from "../testing/fixtures/with-fenced-code.md";
import { createReadSection } from "./read-section.js";
import { createReadMarkdown } from "./read-markdown.js";

async function createMemFs(files: Record<string, string>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, text] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  }
  return fs;
}

describe("readSection", () => {
  it("resolves decoded titles and retains original section bytes and numbering", async () => {
    const prefix = "---\r\ntitle: A &amp; B\r\n---\r\n# 🌍\r\n";
    const parent = "## A &amp; B\r\nBody é &copy;\r\n```md\r\n## Hidden &amp;\r\n```\r\n";
    const child = "### &#x1F30D; *&copy;* `&amp;` \\&amp;\r\nChild\r\n\r\n";
    const next = "Setext &amp; title\r\n------------------\r\n";
    const dependencies = {
      fs: await createMemFs({ "/repo/entities.md": prefix + parent + child + next }),
      cwd: "/repo"
    };
    const readSection = createReadSection(dependencies);
    await expect(createReadMarkdown(dependencies)({ file: "entities.md" })).resolves.toMatchObject({
      frontmatter: { title: "A &amp; B" },
      sections: [
        { depth: 1, title: "🌍", number: null },
        { depth: 2, title: "A & B", number: "1" },
        { depth: 3, title: "🌍 © &amp; &amp;", number: "1.1" },
        { depth: 2, title: "Setext & title", number: "2" }
      ]
    });
    await expect(readSection({ file: "entities.md", section: "A & B" }))
      .resolves.toMatchObject({ markdown: parent + child });
    await expect(readSection({ file: "entities.md", section: "1", includeChildren: false }))
      .resolves.toMatchObject({ markdown: parent });
    await expect(readSection({ file: "entities.md", section: "🌍 © &amp; &amp;" }))
      .resolves.toMatchObject({ markdown: child });
  });

  it("reads sections after literal comments with original Unicode and CRLF bytes", async () => {
    const prefix = [
      "---", "title: café", "example: '<!--'", "---", "# 🌍", "",
      "```html", "<!--", "```", ""
    ].join("\r\n");
    const parent = "## Visible é\r\n\uFEFFbody 🌍\r\n<!--\r\n## Hidden\r\n-->\r\n";
    const child = "### Child\r\n`<!--`\r\n\r\n";
    const dependencies = {
      fs: await createMemFs({ "/repo/docs/comments.md": prefix + parent + child }),
      cwd: "/repo"
    };
    const readMarkdown = createReadMarkdown(dependencies);
    const readSection = createReadSection(dependencies);

    await expect(readMarkdown({ file: "docs/comments.md" })).resolves.toEqual({
      file: "docs/comments.md",
      frontmatter: { title: "café", example: "<!--" },
      sections: [
        { depth: 1, title: "🌍", number: null },
        { depth: 2, title: "Visible é", number: "1" },
        { depth: 3, title: "Child", number: "1.1" }
      ]
    });
    await expect(readSection({ file: "docs/comments.md", section: "Visible é" }))
      .resolves.toMatchObject({ markdown: parent + child });
    await expect(readSection({ file: "docs/comments.md", section: "1", includeChildren: false }))
      .resolves.toMatchObject({ markdown: parent });
  });

  it("returns identical markdown when resolving by section number or title", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/nested.md": nestedFixture }),
      cwd: "/repo"
    });

    const [byNumber, byTitle] = await Promise.all([
      readSection({ file: "docs/nested.md", section: "1" }),
      readSection({ file: "docs/nested.md", section: "Child One" })
    ]);

    expect(byNumber).toEqual(byTitle);
    expect(byNumber).toEqual({
      file: "docs/nested.md",
      markdown: "## Child One\n\nContent for child one.\n\n### Grandchild One\n\nNested content.\n\n",
      section: {
        depth: 2,
        number: "1",
        title: "Child One"
      }
    });
  });

  it("navigates multiline Unicode headings while preserving section bytes and numbering", async () => {
    const frontmatter = "---\r\nowner: docs\r\n---\r\n";
    const title = "Café\r\n🦊\r\n===\r\n\r\n";
    const section = "Résumé *première\r\npartie*\r\n---\r\n\r\n```md\r\nHidden\r\nheading\r\n---\r\n```\r\n\r\n";
    const child = "### Enfant\r\n\r\nTexte.\r\n\r\n";
    const sibling = "Suite\r\nfinale\r\n---\r\nFin.\r\n";
    const options = {
      fs: await createMemFs({ "/repo/doc.md": frontmatter + title + section + child + sibling }),
      cwd: "/repo"
    };
    const readMarkdown = createReadMarkdown(options);
    const readSection = createReadSection(options);

    await expect(readMarkdown({ file: "doc.md" })).resolves.toEqual({
      file: "doc.md",
      frontmatter: { owner: "docs" },
      sections: [
        { depth: 1, title: "Café 🦊", number: null },
        { depth: 2, title: "Résumé première partie", number: "1" },
        { depth: 3, title: "Enfant", number: "1.1" },
        { depth: 2, title: "Suite finale", number: "2" }
      ]
    });
    const byNumber = await readSection({ file: "doc.md", section: "1" });
    expect(byNumber.markdown).toBe(section + child);
    await expect(readSection({ file: "doc.md", section: "Résumé première partie" }))
      .resolves.toEqual(byNumber);
    await expect(readSection({ file: "doc.md", section: "1", includeChildren: false }))
      .resolves.toMatchObject({ markdown: section });
  });

  it("stops at the next heading of any depth when includeChildren is false", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/nested.md": nestedFixture }),
      cwd: "/repo"
    });

    await expect(
      readSection({ file: "docs/nested.md", section: "Root Section", includeChildren: false })
    ).resolves.toEqual({
      file: "docs/nested.md",
      section: { depth: 1, number: null, title: "Root Section" },
      markdown: "# Root Section\n\nRoot intro.\n\n"
    });
  });

  it("selects an unnumbered title over a duplicate child title", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/overview.md": "# Overview\n\nIntro.\n\n## Overview\n\nDetails.\n" }),
      cwd: "/repo"
    });

    await expect(readSection({ file: "docs/overview.md", section: "Overview" })).resolves.toMatchObject({
      markdown: "# Overview\n\nIntro.\n\n## Overview\n\nDetails.\n",
      section: { depth: 1, number: null, title: "Overview" }
    });
  });

  it("selects a numbered child path before an unnumbered numeric title", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/numeric.md": "# 1\n\nIntro.\n\n## Child\n\nDetails.\n" }),
      cwd: "/repo"
    });

    await expect(readSection({ file: "docs/numeric.md", section: "1" })).resolves.toMatchObject({
      markdown: "## Child\n\nDetails.\n",
      section: { depth: 2, number: "1", title: "Child" }
    });
  });

  it("rejects empty file paths and section ids before resolving sections", async () => {
    const readSection = createReadSection({
      fs: {
        ...await createMemFs({}),
        async getattr(filePath) {
          throw new Error(`should not read ${filePath}`);
        }
      },
      cwd: "/repo"
    });

    await expect(readSection({ file: "", section: "1" })).rejects.toThrowError(
      new UserError("invalid file: expected a non-empty path")
    );
    await expect(readSection({ file: "docs/simple.md", section: "   " })).rejects.toThrowError(
      new UserError("invalid section: expected a non-empty section id")
    );
  });

  it("preserves fenced code blocks and trailing blank lines exactly", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/with-fenced-code.md": fencedCodeFixture }),
      cwd: "/repo"
    });

    await expect(
      readSection({ file: "docs/with-fenced-code.md", section: "Code Example", includeChildren: false })
    ).resolves.toEqual({
      file: "docs/with-fenced-code.md",
      section: { depth: 1, number: null, title: "Code Example" },
      markdown: [
        "# Code Example",
        "",
        "Intro text.",
        "",
        "```ts",
        "# not a heading",
        "## still not a heading",
        "const snippet = `### not a heading either`;",
        "```",
        "",
        ""
      ].join("\n")
    });
  });

  it("defaults includeChildren to true", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/nested.md": nestedFixture }),
      cwd: "/repo"
    });

    const implicitChildren = await readSection({ file: "docs/nested.md", section: "1" });
    const explicitChildren = await readSection({
      file: "docs/nested.md",
      section: "1",
      includeChildren: true
    });

    expect(implicitChildren).toEqual(explicitChildren);
  });

  it("treats includeChildren=false on a leaf section the same as the default", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/nested.md": nestedFixture }),
      cwd: "/repo"
    });

    const [defaultResult, leafOnlyResult] = await Promise.all([
      readSection({ file: "docs/nested.md", section: "Child Two" }),
      readSection({ file: "docs/nested.md", section: "Child Two", includeChildren: false })
    ]);

    expect(leafOnlyResult).toEqual(defaultResult);
    expect(leafOnlyResult.markdown).toBe("## Child Two\n\nContent for child two.\n");
  });

  it("accepts both relative and absolute file paths", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({ "/repo/docs/nested.md": nestedFixture }),
      cwd: "/repo"
    });

    const [relativeResult, absoluteResult] = await Promise.all([
      readSection({ file: "docs/nested.md", section: "1" }),
      readSection({ file: "/repo/docs/nested.md", section: "1" })
    ]);

    expect(relativeResult.markdown).toBe(absoluteResult.markdown);
    expect(relativeResult.section).toEqual(absoluteResult.section);
    expect(relativeResult.file).toBe("docs/nested.md");
    expect(absoluteResult.file).toBe("/repo/docs/nested.md");
  });

  it("throws a UserError when the file is missing", async () => {
    const readSection = createReadSection({ fs: await createMemFs({}), cwd: "/repo" });

    await expect(readSection({ file: "docs/missing.md", section: "1" })).rejects.toThrowError(
      new UserError("file not found: docs/missing.md")
    );
  });

  it("throws the resolver error for empty and frontmatter-only files", async () => {
    const readSection = createReadSection({
      fs: await createMemFs({
        "/repo/docs/empty.md": "",
        "/repo/docs/frontmatter-only.md": ["---", "title: Only Metadata", "---", ""].join("\n")
      }),
      cwd: "/repo"
    });

    await expect(readSection({ file: "docs/empty.md", section: "1" })).rejects.toThrowError(
      new UserError(
        'no section matching "1" (try \'poe-code plan markdown-read\' to see the table of contents)'
      )
    );

    await expect(
      readSection({ file: "docs/frontmatter-only.md", section: "1" })
    ).rejects.toThrowError(
      new UserError(
        'no section matching "1" (try \'poe-code plan markdown-read\' to see the table of contents)'
      )
    );
  });

  it("wraps unreadable file errors and malformed frontmatter in UserError", async () => {
    const unreadable = createReadSection({
      fs: {
        ...await createMemFs({}),
        async lookup() {
          const error = Object.assign(new Error("EACCES: permission denied, open '/repo/docs/secret.md'"), {
            code: "EACCES"
          });

          throw error;
        }
      },
      cwd: "/repo"
    });

    await expect(unreadable({ file: "docs/secret.md", section: "1" })).rejects.toThrowError(
      new UserError("EACCES: permission denied, open '/repo/docs/secret.md'")
    );

    const malformed = createReadSection({
      fs: await createMemFs({
        "/repo/docs/bad-frontmatter.md": ["---", "title: demo: broken", "---", "", "# Broken"].join(
          "\n"
        )
      }),
      cwd: "/repo"
    });

    await expect(
      malformed({ file: "docs/bad-frontmatter.md", section: "Broken" })
    ).rejects.toThrowError(
      expect.objectContaining({
        message: expect.stringContaining("invalid frontmatter in docs/bad-frontmatter.md:")
      })
    );
  });
});
