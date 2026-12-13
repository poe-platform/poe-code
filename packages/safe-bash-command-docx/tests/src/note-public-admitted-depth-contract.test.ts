import { it } from "vitest";
import { checkNoteDepth } from "../tests/fixtures/note-depth-public.js";
for (const strict of [false, true]) for (const depth of [32, 4096])
for (const kind of ["footnote", "endnote"] as const) for (const route of ["sdk", "cli"] as const)
it(`public ${kind} census and body edit retain unselected admitted depth ${depth}; strict=${strict}; ${route}`, async () => {
  await checkNoteDepth({ strict, depth, kind, route });
});
