import { createNativeFs } from "../testing/filesystem.js";

import { readFuseFile, statFusePath, setattrFusePath } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it, vi } from "vitest";

import type { ActionContext, Row } from "toolcraft-design";
import { buildPlanExplorerConfig } from "./explorer-config.js";
import type { PlanEntry } from "./types.js";

function plan(overrides: Partial<PlanEntry> = {}): PlanEntry {
  return {
    path: "docs/plans/feature.md",
    absolutePath: "/repo/docs/plans/feature.md",
    kind: "plan",
    typeLabel: "Plan",
    detail: "design doc",
    format: "markdown",
    title: "Feature",
    updatedAt: 1,
    readiness: "draft",
    ...overrides
  };
}

function actionContext(
  row: Row,
  overrides: Partial<ActionContext<void>> = {}
): ActionContext<void> {
  return {
    row,
    rows: [row],
    filter: "",
    refresh: vi.fn(async () => undefined),
    reloadDetail: vi.fn(),
    openModal: vi.fn(async () => undefined),
    suspendAnd: vi.fn(async (fn) => fn()),
    toast: vi.fn(),
    confirm: vi.fn(async () => true),
    promptText: vi.fn(async () => null),
    exit: vi.fn(),
    ...overrides
  };
}

describe("buildPlanExplorerConfig", () => {
  it("maps plan entries to explorer rows and refreshes from onRefresh through the builder callback", async () => {
    const initial = plan({
      path: "docs/plans/feature.md",
      absolutePath: "/repo/docs/plans/feature.md",
      kind: "pipeline",
      typeLabel: "Pipeline",
      detail: "0/1 done"
    });
    const refreshed = plan({
      path: "docs/plans/fresh.md",
      absolutePath: "/repo/docs/plans/fresh.md",
      kind: "experiment",
      typeLabel: "Experiment",
      detail: "minimize / open"
    });
    const onRefresh = vi.fn(async () => [refreshed]);

    const config = buildPlanExplorerConfig({
      plans: [initial],
      fs: await createNativeFs(),
      variables: {},
      onRefresh
    });

    expect(config.title).toBe("Plans");
    expect(config.multiSelect).toBe(false);
    expect(config.emptyHint).toBe("No plans found");
    expect(config.mouse).toBe(false);
    const detailPane = config.panes?.[1];
    expect(detailPane?.title).toBe("Plan");
    expect(
      detailPane?.kind === "detail"
        ? detailPane.titleForRow?.((await config.rows!())[0])
        : undefined
    ).toBe("/repo/docs/plans/feature.md");
    expect(config.reorder).toBeDefined();
    expect(config.refresh).toEqual(expect.any(Function));
    await expect(config.rows!()).resolves.toEqual([
      {
        id: "/repo/docs/plans/feature.md",
        title: "feature.md",
        subtitle: "0/1 done",
        badge: { text: "Pipeline" },
        group: "Active"
      }
    ]);
    expect(onRefresh).not.toHaveBeenCalled();

    await config.refresh!();
    await expect(config.rows!()).resolves.toEqual([
      {
        id: "/repo/docs/plans/fresh.md",
        title: "fresh.md",
        subtitle: "minimize / open",
        badge: { text: "Experiment" },
        group: "Active"
      }
    ]);
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("adds a trailing check only to ready plan titles", async () => {
    const draft = plan();
    const ready = plan({
      path: "docs/plans/ready.md",
      absolutePath: "/repo/docs/plans/ready.md",
      readiness: "ready"
    });
    const config = buildPlanExplorerConfig({
      plans: [ready, draft],
      fs: await createNativeFs(),
      variables: {},
      onRefresh: async () => [ready, draft]
    });

    expect((await config.rows!()).map((row) => row.title)).toEqual(["ready.md ✓", "feature.md"]);
  });

  it("keeps plan order stable while toggling readiness", async () => {
    const selected = plan({
      path: "docs/plans/selected.md",
      absolutePath: "/repo/docs/plans/selected.md"
    });
    const other = plan({
      path: "docs/plans/other.md",
      absolutePath: "/repo/docs/plans/other.md"
    });
    const selectedReady = { ...selected, readiness: "ready" as const };
    const fs = await createNativeFs({
      "/repo/docs/plans/selected.md": "---\nreadiness: draft\n---\n# Selected\n",
      "/repo/docs/plans/other.md": "# Other\n"
    });
    const onRefresh = vi.fn(async () => [selectedReady, other]);
    const config = buildPlanExplorerConfig({
      plans: [other, selected],
      fs,
      variables: {},
      onRefresh
    });
    const rows = await config.rows!();
    const refresh = vi.fn(async () => config.refresh!());
    const ctx = actionContext(rows[1]!, { refresh });

    await config.actions.find((action) => action.id === "readiness")!.handler(ctx);

    expect((await config.rows!()).map((row) => row.title)).toEqual(["other.md", "selected.md ✓"]);
    expect(refresh).toHaveBeenCalledOnce();
    expect(ctx.toast).toHaveBeenCalledWith("Marked selected.md ready", "info");
  });

  it("reorders ready plans by changing only the moved file modification time", async () => {
    const first = plan({
      path: "docs/plans/first.md",
      absolutePath: "/repo/docs/plans/first.md",
      readiness: "ready",
      updatedAt: 3_000
    });
    const second = plan({
      path: "docs/plans/second.md",
      absolutePath: "/repo/docs/plans/second.md",
      readiness: "ready",
      updatedAt: 2_000
    });
    const draft = plan({
      path: "docs/plans/draft.md",
      absolutePath: "/repo/docs/plans/draft.md",
      readiness: "draft",
      updatedAt: 1_000
    });
    const fs = await createNativeFs({
      [first.absolutePath]: "# First",
      [second.absolutePath]: "# Second",
      [draft.absolutePath]: "# Draft"
    });
    await setattrFusePath(fs, first.absolutePath, {
      atimeNs: BigInt(3_000) * 1000000n,
      mtimeNs: BigInt(3_000) * 1000000n
    });
    await setattrFusePath(fs, second.absolutePath, {
      atimeNs: BigInt(2_000) * 1000000n,
      mtimeNs: BigInt(2_000) * 1000000n
    });
    await setattrFusePath(fs, draft.absolutePath, {
      atimeNs: BigInt(1_000) * 1000000n,
      mtimeNs: BigInt(1_000) * 1000000n
    });
    const config = buildPlanExplorerConfig({
      plans: [first, second, draft],
      fs,
      variables: {},
      onRefresh: async () => [
        {
          ...second,
          updatedAt: Number((await statFusePath(fs, second.absolutePath)).mtimeNs) / 1e6
        },
        first,
        draft
      ]
    });
    const [firstRow, secondRow, draftRow] = await config.rows!();

    await config.reorder!.onReorder([secondRow!.id, firstRow!.id, draftRow!.id], {
      movedId: secondRow!.id,
      refresh: async () => config.refresh!(),
      toast: vi.fn()
    });

    expect(Number((await statFusePath(fs, second.absolutePath)).mtimeNs) / 1e6).toBeGreaterThan(
      3_000
    );
    expect(Number((await statFusePath(fs, first.absolutePath)).mtimeNs) / 1e6).toBe(3_000);
    expect(Number((await statFusePath(fs, draft.absolutePath)).mtimeNs) / 1e6).toBe(1_000);
    expect((await config.rows!()).map((row) => row.title)).toEqual([
      "second.md ✓",
      "first.md ✓",
      "draft.md"
    ]);
  });

  it("rejects reordering a plan across a readiness boundary", async () => {
    const ready = plan({
      path: "docs/plans/ready.md",
      absolutePath: "/repo/docs/plans/ready.md",
      readiness: "ready",
      updatedAt: 2_000
    });
    const draft = plan({
      path: "docs/plans/draft.md",
      absolutePath: "/repo/docs/plans/draft.md",
      updatedAt: 1_000
    });
    const config = buildPlanExplorerConfig({
      plans: [ready, draft],
      fs: await createNativeFs({
        [ready.absolutePath]: "# Ready",
        [draft.absolutePath]: "# Draft"
      }),
      variables: {},
      onRefresh: async () => [ready, draft]
    });
    const [readyRow, draftRow] = await config.rows!();

    await expect(
      config.reorder!.onReorder([draftRow!.id, readyRow!.id], {
        movedId: draftRow!.id,
        refresh: vi.fn(),
        toast: vi.fn()
      })
    ).rejects.toThrow("Plans can only be reordered within the same readiness group");
  });

  it("allows a ready plan to move into the last position of the ready group", async () => {
    const moved = plan({
      path: "docs/plans/moved.md",
      absolutePath: "/repo/docs/plans/moved.md",
      readiness: "ready",
      updatedAt: 3_000
    });
    const ready = plan({
      path: "docs/plans/ready.md",
      absolutePath: "/repo/docs/plans/ready.md",
      readiness: "ready",
      updatedAt: 2_000
    });
    const draft = plan({
      path: "docs/plans/draft.md",
      absolutePath: "/repo/docs/plans/draft.md",
      updatedAt: 1_000
    });
    const fs = await createNativeFs({
      [moved.absolutePath]: "# Moved",
      [ready.absolutePath]: "# Ready",
      [draft.absolutePath]: "# Draft"
    });
    await setattrFusePath(fs, moved.absolutePath, {
      atimeNs: BigInt(3_000) * 1000000n,
      mtimeNs: BigInt(3_000) * 1000000n
    });
    await setattrFusePath(fs, ready.absolutePath, {
      atimeNs: BigInt(2_000) * 1000000n,
      mtimeNs: BigInt(2_000) * 1000000n
    });
    await setattrFusePath(fs, draft.absolutePath, {
      atimeNs: BigInt(1_000) * 1000000n,
      mtimeNs: BigInt(1_000) * 1000000n
    });
    const config = buildPlanExplorerConfig({
      plans: [moved, ready, draft],
      fs,
      variables: {},
      onRefresh: async () => [ready, moved, draft]
    });
    const [movedRow, readyRow, draftRow] = await config.rows!();

    await expect(
      config.reorder!.onReorder([readyRow!.id, movedRow!.id, draftRow!.id], {
        movedId: movedRow!.id,
        refresh: vi.fn(),
        toast: vi.fn()
      })
    ).resolves.toBeUndefined();
  });

  it("loads detail markdown for the matching entry", async () => {
    const entry = plan();
    const fs = await createNativeFs();
    const loadDetailMarkdown = vi.fn(async () => "# Feature\n\nPreview");
    const config = buildPlanExplorerConfig({
      plans: [entry],
      fs,
      variables: {},
      onRefresh: async () => [entry],
      loadDetailMarkdown
    });
    const [row] = await config.rows!();

    const items = await config.detail!.items(row!, {
      width: 80,
      height: 20,
      signal: new AbortController().signal,
      row: row!
    });

    expect(loadDetailMarkdown).toHaveBeenCalledWith(entry, fs);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: entry.absolutePath });
    expect(
      await items[0]!.render({
        width: 80,
        height: 20,
        signal: new AbortController().signal,
        row: row!
      })
    ).toBe("# Feature\n\nPreview");
  });

  it("abbreviates the home directory in the selected plan title", async () => {
    const entry = plan({
      absolutePath: "/Users/kjopek/Workspace/poe-code/docs/plans/feature.md"
    });
    const config = buildPlanExplorerConfig({
      plans: [entry],
      fs: await createNativeFs(),
      variables: {},
      homeDir: "/Users/kjopek",
      onRefresh: async () => [entry]
    });
    const detailPane = config.panes?.[1];

    expect(
      detailPane?.kind === "detail"
        ? detailPane.titleForRow?.((await config.rows!())[0])
        : undefined
    ).toBe("~/Workspace/poe-code/docs/plans/feature.md");
  });

  it("collects the save reason in an in-layout text overlay", async () => {
    const entry = plan();
    const fs = await createNativeFs({ [entry.absolutePath]: "# Feature" });
    const config = buildPlanExplorerConfig({
      plans: [entry],
      fs,
      variables: {},
      onRefresh: async () => [entry]
    });
    const [row] = await config.rows!();
    const ctx = actionContext(row!, { promptText: vi.fn(async () => "Waiting for API") });

    await config.actions.find((action) => action.id === "save-for-later")!.handler(ctx);

    expect(ctx.promptText).toHaveBeenCalledWith({
      title: "Save plan for later",
      label: "Why are you saving this plan for later?",
      placeholder: "Reason"
    });
    await expect(
      readFuseFile(fs, "/repo/docs/plans/later/feature.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("Waiting for API");
  });

  it("keeps duplicate visible rows bound to their displayed entries", async () => {
    const first = plan({
      path: "docs/plans/first.md",
      absolutePath: "/repo/docs/plans/shared.md",
      title: "First",
      detail: "first"
    });
    const second = plan({
      path: "docs/plans/second.md",
      absolutePath: "/repo/docs/plans/shared.md",
      title: "Second",
      detail: "second"
    });
    const config = buildPlanExplorerConfig({
      plans: [first, second],
      fs: await createNativeFs(),
      variables: {},
      onRefresh: async () => [first, second],
      loadDetailMarkdown: async (entry) => `# ${entry.title}`
    });
    const rows = await config.rows!();

    expect(rows[0]?.id).not.toBe(rows[1]?.id);
    const items = await config.detail!.items(rows[0]!, {
      width: 80,
      height: 20,
      signal: new AbortController().signal,
      row: rows[0]!
    });
    expect(
      items[0]!.render({
        width: 80,
        height: 20,
        signal: new AbortController().signal,
        row: rows[0]!
      })
    ).toBe("# First");
  });

  it("returns no detail items when the detail load is aborted", async () => {
    const entry = plan();
    let resolveLoad: (value: string) => void = () => undefined;
    const loadDetailMarkdown = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve;
        })
    );
    const config = buildPlanExplorerConfig({
      plans: [entry],
      fs: await createNativeFs(),
      variables: {},
      onRefresh: async () => [entry],
      loadDetailMarkdown
    });
    const [row] = await config.rows!();
    const controller = new AbortController();

    const pending = config.detail!.items(row!, {
      width: 80,
      height: 20,
      signal: controller.signal,
      row: row!
    });
    controller.abort();

    await expect(pending).resolves.toEqual([]);
    resolveLoad("# Late");
  });

  it("edits a plan through suspendAnd, refreshes, and shows an info toast", async () => {
    const entry = plan({
      path: "docs/plans/edit-me.md",
      absolutePath: "/repo/docs/plans/edit-me.md"
    });
    const config = buildPlanExplorerConfig({
      plans: [entry],
      fs: await createNativeFs({ "/repo/docs/plans/edit-me.md": "# Edit me" }),
      variables: { EDITOR: "true" },
      onRefresh: async () => [entry]
    });
    const [row] = await config.rows!();
    const ctx = actionContext(row!);

    await config.actions.find((action) => action.id === "edit")!.handler(ctx);

    expect(ctx.suspendAnd).toHaveBeenCalledOnce();
    expect(ctx.refresh).toHaveBeenCalledOnce();
    expect(ctx.toast).toHaveBeenCalledWith("Edited edit-me.md", "info");
  });

  it("archives and deletes plans with destructive actions", async () => {
    const archiveEntry = plan({
      path: "docs/plans/archive-me.md",
      absolutePath: "/repo/docs/plans/archive-me.md"
    });
    const deleteEntry = plan({
      path: "docs/plans/delete-me.md",
      absolutePath: "/repo/docs/plans/delete-me.md"
    });
    const fs = await createNativeFs({
      "/repo/docs/plans/archive-me.md": "# Archive",
      "/repo/docs/plans/delete-me.md": "# Delete"
    });
    const config = buildPlanExplorerConfig({
      plans: [archiveEntry, deleteEntry],
      fs,
      variables: {},
      onRefresh: async () => []
    });
    const rows = await config.rows!();
    const archiveCtx = actionContext(rows[0]!);
    const deleteCtx = actionContext(rows[1]!);

    await config.actions.find((action) => action.id === "archive")!.handler(archiveCtx);
    await config.actions.find((action) => action.id === "delete")!.handler(deleteCtx);

    await expect(
      readFuseFile(fs, "/repo/docs/plans/archive/archive-me.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# Archive");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/delete-me.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).rejects.toThrow();
    expect(config.actions.find((action) => action.id === "archive")?.destructive).toBe(true);
    expect(config.actions.find((action) => action.id === "delete")?.destructive).toBe(true);
    expect(config.actions.find((action) => action.id === "delete")?.accelerator).toBe("x");
    expect(archiveCtx.toast).toHaveBeenCalledWith("Archived archive-me.md", "warning");
    expect(deleteCtx.toast).toHaveBeenCalledWith("Deleted delete-me.md", "error");
  });

  it("saves and restores plans for later while prompting only for the first reason", async () => {
    const activeEntry = plan({
      path: "docs/plans/active.md",
      absolutePath: "/repo/docs/plans/active.md"
    });
    const rememberedEntry = plan({
      path: "docs/plans/remembered.md",
      absolutePath: "/repo/docs/plans/remembered.md",
      savedForLater: { reason: "Existing reason" }
    });
    const laterEntry = plan({
      path: "docs/plans/later/deferred.md",
      absolutePath: "/repo/docs/plans/later/deferred.md",
      savedForLater: { reason: "Existing reason" }
    });
    const fs = await createNativeFs({
      "/repo/docs/plans/active.md": "# Active\n",
      "/repo/docs/plans/remembered.md": [
        "---",
        "saved_for_later:",
        "  reason: Existing reason",
        "---",
        "# Remembered"
      ].join("\n"),
      "/repo/docs/plans/later/deferred.md": [
        "---",
        "saved_for_later:",
        "  reason: Existing reason",
        "---",
        "# Deferred"
      ].join("\n")
    });
    const promptSaveReason = vi.fn(async () => "Blocked on API contract");
    const config = buildPlanExplorerConfig({
      plans: [activeEntry, rememberedEntry, laterEntry],
      fs,
      variables: {},
      onRefresh: async () => [],
      promptSaveReason
    });
    const rows = await config.rows!();
    const saveAction = config.actions.find((action) => action.id === "save-for-later")!;

    await saveAction.handler(actionContext(rows[0]!));
    await saveAction.handler(actionContext(rows[1]!));
    await saveAction.handler(actionContext(rows[2]!));

    expect(promptSaveReason).toHaveBeenCalledOnce();
    await expect(
      readFuseFile(fs, "/repo/docs/plans/later/active.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("reason: Blocked on API contract");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/later/remembered.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("reason: Existing reason");
    await expect(
      readFuseFile(fs, "/repo/docs/plans/deferred.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toContain("reason: Existing reason");
  });

  it("labels saved-for-later rows with their own group and reason", async () => {
    const activeEntry = plan({
      path: "docs/plans/active.md",
      absolutePath: "/repo/docs/plans/active.md",
      detail: "design doc"
    });
    const laterEntry = plan({
      path: "docs/plans/later/deferred.md",
      absolutePath: "/repo/docs/plans/later/deferred.md",
      detail: "Deferred",
      savedForLater: { reason: "Blocked on API contract" }
    });
    const config = buildPlanExplorerConfig({
      plans: [activeEntry, laterEntry],
      fs: await createNativeFs(),
      variables: {},
      onRefresh: async () => [activeEntry, laterEntry]
    });

    await expect(config.rows!()).resolves.toEqual([
      expect.objectContaining({
        title: "active.md",
        subtitle: "design doc",
        group: "Active"
      }),
      expect.objectContaining({
        title: "deferred.md",
        subtitle: "Deferred · Later: Blocked on API contract",
        group: "Saved for later"
      })
    ]);
  });

  it("reports completed destructive actions even when refreshing fails", async () => {
    const archiveEntry = plan({
      path: "docs/plans/archive.md",
      absolutePath: "/repo/docs/plans/archive.md"
    });
    const deleteEntry = plan({
      path: "docs/plans/delete.md",
      absolutePath: "/repo/docs/plans/delete.md"
    });
    const fs = await createNativeFs({
      "/repo/docs/plans/archive.md": "# Archive",
      "/repo/docs/plans/delete.md": "# Delete"
    });
    const config = buildPlanExplorerConfig({
      plans: [archiveEntry, deleteEntry],
      fs,
      variables: {},
      onRefresh: async () => []
    });
    const rows = await config.rows!();
    const archiveCtx = actionContext(rows[0]!, {
      refresh: vi.fn(async () => {
        throw new Error("refresh failed");
      })
    });
    const deleteCtx = actionContext(rows[1]!, {
      refresh: vi.fn(async () => {
        throw new Error("refresh failed");
      })
    });

    await expect(
      config.actions.find((action) => action.id === "archive")!.handler(archiveCtx)
    ).resolves.toBeUndefined();
    await expect(
      config.actions.find((action) => action.id === "delete")!.handler(deleteCtx)
    ).resolves.toBeUndefined();
    expect(archiveCtx.toast).toHaveBeenCalledWith("Archived archive.md; refresh failed", "warning");
    expect(deleteCtx.toast).toHaveBeenCalledWith("Deleted delete.md; refresh failed", "error");
  });

  it("rebuilds entry lookups when rows refresh", async () => {
    const initial = plan({
      path: "docs/plans/old.md",
      absolutePath: "/repo/docs/plans/old.md"
    });
    const refreshed = plan({
      path: "docs/plans/new.md",
      absolutePath: "/repo/docs/plans/new.md"
    });
    const fs = await createNativeFs({ "/repo/docs/plans/new.md": "# New" });
    const config = buildPlanExplorerConfig({
      plans: [initial],
      fs,
      variables: {},
      onRefresh: async () => [refreshed]
    });

    await config.rows!();
    await config.refresh!();
    const rows = await config.rows!();
    await config.actions
      .find((action) => action.id === "archive")!
      .handler(actionContext(rows[0]!));

    await expect(
      readFuseFile(fs, "/repo/docs/plans/archive/new.md").then((bytes) =>
        new TextDecoder().decode(bytes)
      )
    ).resolves.toBe("# New");
  });

  it("does not expose a new-plan action", async () => {
    const entry = plan();
    const config = buildPlanExplorerConfig({
      plans: [entry],
      fs: await createNativeFs(),
      variables: {},
      onRefresh: async () => [entry]
    });
    expect(config.actions.some((action) => action.id === "new")).toBe(false);
    expect(config.actions.some((action) => action.key === "n")).toBe(false);
  });
  it("reorders through the retained plan inode after its pathname becomes a symlink", async () => {
    const first = plan({ absolutePath: "/repo/docs/plans/first.md", path: "docs/plans/first.md" });
    const second = plan({
      absolutePath: "/repo/docs/plans/second.md",
      path: "docs/plans/second.md"
    });
    const fs = await createNativeFs({
      [first.absolutePath]: "# First",
      [second.absolutePath]: "# Second",
      "/outside.md": "outside"
    });
    const outside = await statFusePath(fs, "/outside.md");
    const lookup = fs.lookup.bind(fs);
    let swapped = false;
    vi.spyOn(fs, "lookup").mockImplementation(async (parent, name, options) => {
      const entry = await lookup(parent, name, options);
      if (!swapped && new TextDecoder().decode(name) === "second.md") {
        swapped = true;
        await fs.rename!(parent, name, parent, new TextEncoder().encode("retained.md"));
        await fs.symlink!(parent, name, new TextEncoder().encode("/outside.md"));
      }
      return entry;
    });
    const config = buildPlanExplorerConfig({
      plans: [first, second],
      fs,
      variables: {},
      onRefresh: async () => [first, second]
    });
    const [firstRow, secondRow] = await config.rows!();
    await config.reorder!.onReorder([secondRow!.id, firstRow!.id], {
      movedId: secondRow!.id,
      refresh: async () => {},
      toast: vi.fn()
    });
    expect(swapped).toBe(true);
    expect((await statFusePath(fs, "/outside.md")).mtimeNs).toBe(outside.mtimeNs);
    expect((await statFusePath(fs, "/repo/docs/plans/retained.md")).mtimeNs).toBeGreaterThan(
      (await statFusePath(fs, first.absolutePath)).mtimeNs!
    );
  });
});
