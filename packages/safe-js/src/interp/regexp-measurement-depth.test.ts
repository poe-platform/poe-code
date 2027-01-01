import {expect, it} from "vitest";
import {Budget, type CompileTicket} from "./budget.js";
import {CompileScope} from "./regex/compile-guard.js";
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

it.each([0, "cursor"].flatMap(cursor => [false, true].map(property => ({cursor, property}))))(
  "captures cursor $cursor before the compile collector and reads added property $property afterward",
  ({cursor, property}) => {
    const budget = new Budget(), operation = budget.acquireCompileOwner();
    const compilation = new CompileScope(operation.owner);
    try {
      const regex = createSandboxRegex("a+", "g", cursor, compilation);
      const expected = measureSandboxData([regex]) + (property ? 1 + "later".length + "payload".length : 0);
      const tickets = new Set<CompileTicket>();
      let calls = 0;
      tickets.add = ticket => {
        calls++;
        regex.lastIndex = "changed cursor";
        if (property) getRegexProperties(regex).later = "payload";
        return Set.prototype.add.call(tickets, ticket);
      };
      expect(measureSandboxData([regex], {compileTickets: tickets})).toBe(expected);
      expect(calls).toBe(1);
      expect([...tickets]).toEqual([...compilation.tickets]);
    } finally {
      compilation.dispose();
      operation.release();
    }
  }
);
