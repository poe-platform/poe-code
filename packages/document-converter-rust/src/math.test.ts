import {expect, it} from "vitest";
import {convert} from "./index.js";

it("exports fenced matrix math through the portable converter", async () => {
  const result = await convert({mode: "pandoc", format: "docx", document: {
    blocks: [{t: "Para", c: [{t: "Math", c: ["DisplayMath", String.raw`A = \left(\begin{matrix}α & β \\ γ & δ\end{matrix}\right)`]}]}], metadata: {}
  }});
  expect(result.bytes.subarray(0, 4)).toEqual(new Uint8Array([80, 75, 3, 4]));
});

it("cooperatively cancels even matrices containing only empty cells", async () => {
  const controller = new AbortController();
  let yields = 0;
  await expect(convert({mode: "pandoc", format: "docx", document: {
    blocks: [{t: "Para", c: [{t: "Math", c: ["DisplayMath", String.raw`\begin{matrix}` + " & ".repeat(10_000) + String.raw`\end{matrix}`]}]}], metadata: {}
  }}, {signal: controller.signal, cooperate: async () => {if (++yields === 2) controller.abort();}})).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(yields).toBe(2);
});
