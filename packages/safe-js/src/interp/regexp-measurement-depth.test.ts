import {expect, it} from "vitest";
import {createSandboxClosure, createSandboxRegex, getRegexProperties, measureSandboxData, type SandboxValue} from "./values.js";

it.each(["lastIndex", "property"])("measures deep RegExp %s graphs without native recursion", kind => {
  const units = measureSandboxData([createSandboxRegex("a")]) + (kind === "property" ? 5 : 0);
  let value: SandboxValue = "leaf";
  for (let depth = 0; depth < 4096; depth++) {
    const regex = createSandboxRegex("a");
    if (kind === "lastIndex") regex.lastIndex = value;
    else getRegexProperties(regex).next = value;
    value = regex;
  }
  expect(measureSandboxData([value])).toBe(4096 * units + 4);
});

it.each(["lastIndex", "property"])("reads later RegExp properties after the %s retained callback", kind => {
  const regex = createSandboxRegex("a"), properties = getRegexProperties(regex);
  const callback = createSandboxClosure({call: () => undefined, retainedValues: () => {
    properties.later = "longer value";
    return [];
  }});
  if (kind === "lastIndex") regex.lastIndex = callback;
  else properties.first = callback;
  properties.later = "old";
  expect(measureSandboxData([regex])).toBe(measureSandboxData([regex]));
});
