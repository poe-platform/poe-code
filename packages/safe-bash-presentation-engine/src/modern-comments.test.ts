import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readComments, readCommentAuthors, mutateComments } from "./comments.js";
import { deck, context } from "../tests/fixtures/modern-comments.js";
beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((cb: () => void, delay?: number) =>
    delay === 0 ? setImmediate(cb) : timer(cb, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());
describe("modern comment inventory", () => {
  it("reads thread identity, rich text, person identity and reply associations without guessing missing authors", async () => {
    const rows = await readComments(await deck(), {}, context);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      format: "modern",
      id: "{20000000-0000-0000-0000-000000000001}",
      index: null,
      text: "Review & refine\vNext\nLast",
      left: 12700,
      top: -50,
      status: "active",
      threadId: "{20000000-0000-0000-0000-000000000001}",
      parentId: null,
      authorIdentity: {
        name: "Rowan",
        userId: "rowan@example.test",
        providerId: "directory",
        initials: null
      },
      replies: [
        {
          id: "{30000000-0000-0000-0000-000000000001}",
          text: "Answer",
          parentId: "{20000000-0000-0000-0000-000000000001}",
          threadId: "{20000000-0000-0000-0000-000000000001}",
          authorIdentity: null
        }
      ]
    });
  });
  it("inventories reaction instances and opaque mention markup under the owning thread", async () => {
    const row = (await readComments(await deck(), {}, context))[0]!;
    expect(row).toMatchObject({
      reactions: [
        {
          type: "👍",
          instances: [
            {
              authorId: "{40000000-0000-0000-0000-000000000001}",
              timestamp: "2031-01-02T05:00:00Z"
            }
          ]
        }
      ]
    });
    expect("opaqueXml" in row && row.opaqueXml).toContain('person="external-person"');
  });
  it("resolves modern thread and reply selectors with stale fingerprints rejected", async () => {
    const bytes = await deck();
    const row = (await readComments(bytes, {}, context))[0]!;
    if (!("replies" in row)) throw new Error("Modern thread required");
    const reply = row.replies[0]!;
    expect(await readComments(bytes, { selection: { token: reply.selector } }, context)).toEqual([
      reply
    ]);
    expect(await readComments(bytes, { id: reply.id }, context)).toEqual([reply]);
    await expect(
      readComments(
        bytes,
        { selection: { token: JSON.stringify({ ...row.location, fingerprint: "0".repeat(64) }) } },
        context
      )
    ).rejects.toMatchObject({ code: "stale-selection" });

    expect(await readComments(bytes, { selection: { token: row.selector } }, context)).toEqual([
      row
    ]);
  });
  it("inventories author-only decks without creating phantom threads", async () => {
    const bytes = await deck(true);
    expect(await readComments(bytes, {}, context)).toEqual([]);
    expect(await readCommentAuthors(bytes, context)).toMatchObject([
      {
        id: "{10000000-0000-0000-0000-000000000001}",
        name: "Rowan",
        userId: "rowan@example.test",
        providerId: "directory"
      }
    ]);
  });
});

const selection = {
  kind: "slide" as const,
  position: { coordinateSystem: "one-based" as const, value: 1 }
};
it("edits a modern thread and reply without changing identities or opaque metadata", async () => {
  const source = await deck();
  const [thread] = await readComments(source, {}, context);
  if (!thread || !("replies" in thread)) throw new Error("Modern thread required");
  const result = await mutateComments(
    source,
    "set",
    {
      selection: { token: thread.selector },
      text: "Revised & ready\nSecond line",
      left: 123,
      timestamp: "2031-01-03T03:04:05Z"
    },
    context
  );
  expect(result.affected).toBe(1);
  const [edited] = await readComments(result.bytes, {}, context);
  expect(edited).toMatchObject({
    id: thread.id,
    text: "Revised & ready\nSecond line",
    left: 123,
    top: -50,
    timestamp: "2031-01-03T03:04:05Z",
    replies: thread.replies.map((reply) => ({
      id: reply.id,
      text: reply.text,
      opaqueXml: reply.opaqueXml
    })),
    reactions: thread.reactions,
    authorIdentity: thread.authorIdentity
  });
  expect(edited && "opaqueXml" in edited && edited.opaqueXml).toContain('person="external-person"');
  const reply = await mutateComments(
    result.bytes,
    "set",
    { selection, id: thread.replies[0]!.id, text: "Updated answer" },
    context
  );
  expect(
    (await readComments(reply.bytes, { id: thread.replies[0]!.id }, context))[0]
  ).toMatchObject({ text: "Updated answer", parentId: thread.id });
  const removed = await mutateComments(
    reply.bytes,
    "remove",
    { selection, id: thread.replies[0]!.id },
    context
  );
  expect((await readComments(removed.bytes, {}, context))[0]).toMatchObject({
    id: thread.id,
    replies: []
  });
});
it("adds modern comments using an existing author and removes whole threads", async () => {
  const source = await deck();
  const [thread] = await readComments(source, {}, context);
  const added = await mutateComments(
    source,
    "add",
    {
      selection,
      author: "Rowan",
      authorId: "{10000000-0000-0000-0000-000000000001}",
      text: "New thread",
      timestamp: "2031-01-03T00:00:00Z"
    },
    context
  );
  const rows = await readComments(added.bytes, {}, context);
  expect(added.affected).toBe(1);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ id: thread!.id, text: thread!.text });
  expect(rows[1]).toMatchObject({
    format: "modern",
    text: "New thread",
    author: "Rowan",
    replies: []
  });
  expect(rows[1]!.id).not.toBe(rows[0]!.id);
  const removed = await mutateComments(
    added.bytes,
    "remove",
    { selection, id: thread!.id },
    context
  );
  expect((await readComments(removed.bytes, {}, context)).map((row) => row.text)).toEqual([
    "New thread"
  ]);
});

it("rejects ambiguous selection, unknown authors, stale tokens", async () => {
  const source = await deck();
  const original = source.slice();
  const added = await mutateComments(
    source,
    "add",
    { selection, author: "Rowan", text: "New", timestamp: "2031-01-03T00:00:00Z" },
    context
  );
  await expect(
    mutateComments(added.bytes, "set", { selection, text: "Ambiguous" }, context)
  ).rejects.toMatchObject({ code: "ambiguous-selection" });
  await expect(
    mutateComments(
      source,
      "add",
      { selection, author: "Unknown", text: "New", timestamp: "2031-01-03T00:00:00Z" },
      context
    )
  ).rejects.toMatchObject({ code: "invalid-value" });
  const [row] = await readComments(source, {}, context);
  await expect(
    mutateComments(added.bytes, "remove", { selection: { token: row!.selector } }, context)
  ).rejects.toMatchObject({ code: "stale-selection" });
  expect(source).toEqual(original);
});
