import { expect, it } from "vitest";
import { cosDict, cosName, cosRef, cosString, decodePdfString, dictGet } from "../ast.js";
import { mergeFormResourcesSteps, renameFormAppearance } from "./form-defaults.js";

it("merges resource categories without overwriting reserved names or changing original dictionaries", () => {
  const target = cosDict({ Font: cosDict({ F1: cosRef(1), F1_1: cosRef(2) }), ExtGState: cosDict({ GS: cosRef(3) }) });
  const source = cosDict({ Font: cosDict({ F1: cosRef(4), F1_2: cosRef(5), F2: cosRef(6) }), ExtGState: cosDict({ GS: cosRef(7) }), ProcSet: cosName("PDF") });
  const merge = mergeFormResourcesSteps(target, source);
  let step = merge.next();
  while (!step.done) step = merge.next(step.value);
  const { resources, names } = step.value;
  expect(dictGet(resources, "Font")).toEqual(cosDict({ F1: cosRef(1), F1_1: cosRef(2), F1_3: cosRef(4), F1_2: cosRef(5), F2: cosRef(6) }));
  expect(dictGet(target, "Font")).toEqual(cosDict({ F1: cosRef(1), F1_1: cosRef(2) }));
  expect(dictGet(source, "Font")).toEqual(cosDict({ F1: cosRef(4), F1_2: cosRef(5), F2: cosRef(6) }));
  const da = cosString("% /F1 99 Tf\n/F#31 17 Tf /GS gs 0.2 0.3 0.4 rg (/F1) Tj");
  expect(decodePdfString(renameFormAppearance(da, names))).toBe("% /F1 99 Tf\n/F1_3 17 Tf /GS_1 gs 0.2 0.3 0.4 rg (/F1) Tj");
});

it("reuses identical indirect resources and leaves unchanged appearances intact", () => {
  const resource = cosDict({ Font: cosDict({ F1: cosRef(1) }) });
  const merge = mergeFormResourcesSteps(resource, resource);
  let step = merge.next();
  while (!step.done) step = merge.next(step.value);
  expect(step.value.resources).toEqual(resource);
  const da = cosString("/F1 12 Tf 0 g");
  expect(renameFormAppearance(da, step.value.names)).toBe(da);
});
