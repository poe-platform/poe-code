import { expect, it } from "vitest";
import { audioGraphFilterNames, formatIntrospectionOutput } from "./media.js";

it("lists anlmdn as an audio filter and admits it in audio graphs", () => {
  const entry = formatIntrospectionOutput("-filters", []).split("\n")
    .map(line => line.trim().split(" ").filter(Boolean)).find(([name]) => name === "anlmdn");
  expect(entry?.[1]).toBe("A->A");
  expect(audioGraphFilterNames.has("anlmdn")).toBe(true);
});
