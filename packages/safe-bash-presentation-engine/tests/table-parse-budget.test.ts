import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { createPresentation } from "../src/creation.js";
import { readTables } from "../src/table-operations.js";
beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());
const context = {
  limits: { maxBytes: 262144, maxReads: 1000, chunkBytes: 4096 },
  archiveLimits: {
    maxArchiveBytes: 262144,
    maxEntryBytes: 65536,
    maxTotalBytes: 262144,
    maxMembers: 64,
    maxPathBytes: 256,
    maxDepth: 16,
    maxPaxBytes: 1024,
    maxTextBytes: 65536,
    chunkSize: 4096
  },
  xmlLimits: { maxBytes: 65536, maxNodes: 4000, maxDepth: 32 },
  relationshipLimits: { maxBytes: 65536, maxParts: 64, maxRelationships: 64 }
};
it("bounds repeated XML parsing when a slide has many unrelated drawings", async () => {
  const xmlModule = await import("../src/xml.js");
  const bytes = await createPresentation(
    {
      slides: [
        {
          shapes: Array.from({ length: 25 }, (_, i) => ({
            name: `Inspection item ${i}`,
            text: "",
            x: 0,
            y: 0,
            width: 2,
            height: 2
          }))
        }
      ]
    },
    context
  );
  const parse = vi.spyOn(xmlModule, "parseXmlPart");
  try {
    expect(await readTables(bytes, { slide: 1 }, context)).toEqual([]);
    const matching = parse.mock.calls.filter(([input]) =>
      new TextDecoder().decode(input).includes("Inspection item 0")
    );
    expect(matching.length).toBeLessThanOrEqual(4);
  } finally {
    parse.mockRestore();
  }
});
