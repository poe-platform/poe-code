import type { TagAssignment } from "./png.js";
import type { Resources } from "./resources.js";

export function editPdfKeywords(current: string, assignments: readonly TagAssignment[], resources: Resources): string {
  resources.admit("work", current.length * 4 + assignments.length);
  resources.admit("retained", current.length * 64 + assignments.length * 64);
  const added: string[] = [];
  let removed: Set<string> | undefined;
  let requested = false;
  for (const assignment of assignments) {
    resources.admit("work", assignment.value.length * 4);
    resources.admit("retained", assignment.value.length * 4);
    if (assignment.value === "") {
      if (assignment.operation !== "set") continue;
      // An empty assignment discards previously requested additions/removals.
      added.length = 0;
      removed = undefined;
    } else {
      if (assignment.operation !== "set") removed ??= new Set();
      if (assignment.operation === "remove") removed!.add(assignment.value);
      else added.push(assignment.value);
    }
    requested = true;
  }
  if (!requested) return current;

  // ExifTool applies conditional deletions to the original list, then appends
  // all new values. Any += or -= preserves nonmatching original members.
  const kept: string[] = [];
  if (removed && current) {
    let commas = 0;
    let semicolons = 0;
    for (const character of current) {
      if (character === ",") commas++;
      else if (character === ";") semicolons++;
    }
    const members = commas || semicolons
      ? current.split(commas > semicolons ? /,+\s*/ : /;+\s*/)
      : current.trim().split(/\s+/);
    // Perl's split drops trailing empty members; delimiter ties use semicolons.
    while (members.at(-1) === "") members.pop();
    for (const member of members) {
      if (!removed.has(member)) kept.push(member);
    }
  }
  return kept.concat(added).join(", ");
}
