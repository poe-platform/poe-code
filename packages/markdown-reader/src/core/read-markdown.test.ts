import { UserError } from "toolcraft";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile, dirname } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it, onTestFinished } from "vitest";
import simpleFixture from "../testing/fixtures/simple.md";
import withFrontmatterFixture from "../testing/fixtures/with-frontmatter.md";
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

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("readMarkdown", () => {
  it("reads a markdown fixture into the SDK JSON shape", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({ "/repo/docs/with-frontmatter.md": withFrontmatterFixture }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/with-frontmatter.md" })).resolves
      .toMatchInlineSnapshot(`
      {
        "file": "docs/with-frontmatter.md",
        "frontmatter": {
          "owner": "docs",
          "tags": [
            "alpha",
            "beta",
          ],
          "title": "Frontmatter Example",
        },
        "sections": [
          {
            "depth": 1,
            "number": null,
            "title": "Frontmatter Title",
          },
          {
            "depth": 2,
            "number": "1",
            "title": "Details",
          },
        ],
      }
    `);
  });

  it("filters the TOC by numbered section level, not raw heading level", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({ "/repo/docs/simple.md": simpleFixture }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/simple.md", depth: 1 })).resolves.toEqual({
      file: "docs/simple.md",
      frontmatter: {},
      sections: [
        { depth: 2, number: "1", title: "First Section" },
        { depth: 2, number: "2", title: "Second Section" }
      ]
    });
  });

  it("keeps nested sections out of the top level of the TOC", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/nested.md": [
          "# Title",
          "",
          "## Parent",
          "",
          "### Child",
          "",
          "## Sibling",
          ""
        ].join("\n")
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/nested.md", depth: 1 })).resolves.toMatchObject({
      sections: [
        { number: "1", title: "Parent" },
        { number: "2", title: "Sibling" }
      ]
    });

    await expect(readMarkdown({ file: "docs/nested.md", depth: 2 })).resolves.toMatchObject({
      sections: [
        { number: "1", title: "Parent" },
        { number: "1.1", title: "Child" },
        { number: "2", title: "Sibling" }
      ]
    });
  });

  it("returns an empty TOC for depth 0", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({ "/repo/docs/simple.md": simpleFixture }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/simple.md", depth: 0 })).resolves.toEqual({
      file: "docs/simple.md",
      frontmatter: {},
      sections: []
    });
  });

  it("accepts both relative and absolute file paths", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({ "/repo/docs/simple.md": simpleFixture }),
      cwd: "/repo"
    });

    const [relativeResult, absoluteResult] = await Promise.all([
      readMarkdown({ file: "docs/simple.md" }),
      readMarkdown({ file: "/repo/docs/simple.md" })
    ]);

    expect(relativeResult.sections).toEqual(absoluteResult.sections);
    expect(relativeResult.frontmatter).toEqual(absoluteResult.frontmatter);
    expect(relativeResult.file).toBe("docs/simple.md");
    expect(absoluteResult.file).toBe("/repo/docs/simple.md");
  });

  it("returns empty sections for an empty file and for frontmatter-only content", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/empty.md": "",
        "/repo/docs/frontmatter-only.md": ["---", "title: Only Metadata", "---", ""].join("\n")
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/empty.md" })).resolves.toEqual({
      file: "docs/empty.md",
      frontmatter: {},
      sections: []
    });

    await expect(readMarkdown({ file: "docs/frontmatter-only.md" })).resolves.toEqual({
      file: "docs/frontmatter-only.md",
      frontmatter: { title: "Only Metadata" },
      sections: []
    });
  });

  it("reads frontmatter from carriage-return-only markdown", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/metadata.md": [
          "---",
          "title: Metadata",
          "owner: docs",
          "---",
          "# Heading"
        ].join("\r")
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/metadata.md" })).resolves.toMatchObject({
      frontmatter: { title: "Metadata", owner: "docs" },
      sections: [{ depth: 1, number: null, title: "Heading" }]
    });
  });

  it("treats a leading thematic break without a closing frontmatter fence as markdown", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/thematic.md": ["---", "", "***", "", "# Real Heading", ""].join("\n")
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/thematic.md" })).resolves.toEqual({
      file: "docs/thematic.md",
      frontmatter: {},
      sections: [{ depth: 1, number: null, title: "Real Heading" }]
    });
  });

  it("treats a leading thematic break followed by colon prose as markdown", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/thematic-note.md": [
          "---",
          "",
          "Note: this document starts with a horizontal rule.",
          "",
          "# Real Heading",
          ""
        ].join("\n")
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/thematic-note.md" })).resolves.toEqual({
      file: "docs/thematic-note.md",
      frontmatter: {},
      sections: [{ depth: 1, number: null, title: "Real Heading" }]
    });
  });

  it("rejects empty file paths before reading from the filesystem", async () => {
    const readMarkdown = createReadMarkdown({
      fs: {
        ...await createMemFs({}),
        async getattr(filePath) {
          throw new Error(`should not read ${filePath}`);
        }
      },
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "" })).rejects.toThrowError(
      new UserError("invalid file: expected a non-empty path")
    );
    await expect(readMarkdown({ file: "   " })).rejects.toThrowError(
      new UserError("invalid file: expected a non-empty path")
    );
  });

  it("rejects invalid table-of-contents depths", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({ "/repo/docs/simple.md": simpleFixture }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/simple.md", depth: Number.NaN })).rejects.toThrowError(
      new UserError("invalid depth: expected a non-negative integer")
    );
  });

  it("throws a UserError when the file is missing", async () => {
    const readMarkdown = createReadMarkdown({ fs: await createMemFs({}), cwd: "/repo" });

    await expect(readMarkdown({ file: "docs/missing.md" })).rejects.toThrowError(
      new UserError("file not found: docs/missing.md")
    );
  });

  it("wraps unreadable file errors in a UserError", async () => {
    const readMarkdown = createReadMarkdown({
      fs: {
        ...await createMemFs({}),
        async getattr() {
          const error = Object.assign(
            new Error("EACCES: permission denied, open '/repo/docs/secret.md'"),
            {
              code: "EACCES"
            }
          );

          throw error;
        }
      },
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/secret.md" })).rejects.toThrowError(
      new UserError("EACCES: permission denied, open '/repo/docs/secret.md'")
    );
  });

  it("does not treat inherited read error codes as missing files", async () => {
    const readMarkdown = createReadMarkdown({
      fs: {
        ...await createMemFs({}),
        async getattr() {
          throw new Error("plain read failure");
        }
      },
      cwd: "/repo"
    });

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(readMarkdown({ file: "docs/plain.md" })).rejects.toThrowError(
        new UserError("plain read failure")
      );
    });
  });

  it("preserves existing UserError instances from the filesystem dependency", async () => {
    const wrappedError = new UserError("already wrapped");
    const readMarkdown = createReadMarkdown({
      fs: {
        ...await createMemFs({}),
        async getattr() {
          throw wrappedError;
        }
      },
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/already-wrapped.md" })).rejects.toBe(wrappedError);
  });

  it("stringifies non-Error filesystem failures into a UserError", async () => {
    const readMarkdown = createReadMarkdown({
      fs: {
        ...await createMemFs({}),
        async getattr() {
          throw 123;
        }
      },
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/non-error.md" })).rejects.toThrowError(
      new UserError("123")
    );
  });

  it("throws a UserError when the frontmatter is malformed", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/bad-frontmatter.md": ["---", "title: demo: broken", "---", "", "# Broken"].join(
          "\n"
        )
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/bad-frontmatter.md" })).rejects.toThrowError(
      expect.objectContaining({
        message: expect.stringContaining("invalid frontmatter in docs/bad-frontmatter.md:")
      })
    );
  });

  it("rejects malformed frontmatter after a UTF-8 byte-order mark", async () => {
    const readMarkdown = createReadMarkdown({
      fs: await createMemFs({
        "/repo/docs/bom-frontmatter.md": "\uFEFF---\ntitle: demo: broken\n---\n\n# Broken\n"
      }),
      cwd: "/repo"
    });

    await expect(readMarkdown({ file: "docs/bom-frontmatter.md" })).rejects.toThrowError(
      expect.objectContaining({
        message: expect.stringContaining("invalid frontmatter in docs/bom-frontmatter.md:")
      })
    );
  });
});
