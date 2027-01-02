import { expect, test } from "vitest";
import { parseArguments } from "./arguments.js";

test("preserves upstream positional input/output and locale flags", () => {
  expect(parseArguments("vg2svg", ["chart.json", "chart.svg", "-c", "config.json", "-f", "number.json", "-t", "time.json", "-b", "data/", "-s", "2", "--seed=0", "-l", "debug", "-h"]))
    .toMatchObject({ input: "chart.json", output: "chart.svg", config: "config.json", numberLocale: "number.json", timeLocale: "time.json", baseURL: "data/", scale: 2, seed: 0, loglevel: "debug", header: true, format: "svg" });
});

test("defaults to stdin, stdout and SVG and accepts explicit stream operands", () => {
  expect(parseArguments("vega", [])).toMatchObject({ input: "-", output: "-", format: "svg" });
  expect(parseArguments("vg2png", ["-", "-"])).toMatchObject({ input: "-", output: "-", format: "png" });
});

test("infers vega output format and permits an explicit format for stdout", () => {
  expect(parseArguments("vega", ["-i", "chart.json", "-o", "chart.HTML"])).toMatchObject({ input: "chart.json", output: "chart.HTML", format: "html" });
  expect(parseArguments("vega", ["--output-format=pdf", "--test"])).toMatchObject({ format: "pdf", test: true });
  expect(parseArguments("vega", ["--output-format", "png", "--ppi", "144"])).toMatchObject({ format: "png", ppi: 144 });
});

test("supports attached short options, long equals and end of options", () => {
  expect(parseArguments("vg2svg", ["-s2", "-cconfig.json", "--header=false", "--", "-chart.json"]))
    .toMatchObject({ scale: 2, config: "config.json", header: false, input: "-chart.json" });
});

test.each([
  ["vg2svg", ["--ppi", "144"], "only valid for PNG"],
  ["vg2png", ["-h"], "only valid for SVG"],
  ["vg2svg", ["--test"], "only valid for PDF"],
  ["vg2svg", ["--output-format", "png"], "fixed"],
  ["vega", ["--output-format", "jpeg"], "format"],
  ["vega", ["--scale", "0"], "positive"],
  ["vega", ["--scale", "Infinity"], "finite"],
  ["vega", ["--seed", "NaN"], "finite"],
  ["vega", ["--config"], "requires a value"],
  ["vega", ["--bogus"], "unknown option"],
  ["vega", ["a", "b", "c"], "at most"],
  ["vega", ["-o", "a.svg", "in.json", "b.svg"], "output"],
  ["vega", ["-i", "a.json", "b.json"], "input"]
])("rejects invalid %s options %j", (name, args, message) => {
  expect(() => parseArguments(name as "vega", args as string[])).toThrow(message);
});

test("distinguishes SVG header from help", () => {
  expect(parseArguments("vg2svg", ["-h"])).toMatchObject({ header: true, help: false });
  expect(parseArguments("vg2svg", ["--help"])).toMatchObject({ header: false, help: true });
});

test("accepts upstream boolean negation and combined short flags", () => {
  expect(parseArguments("vg2svg", ["--header", "false"])).toMatchObject({ header: false, input: "-" });
  expect(parseArguments("vg2svg", ["--header", "--no-header"])).toMatchObject({ header: false });
  expect(parseArguments("vg2svg", ["-h=false"])).toMatchObject({ header: false });
  expect(parseArguments("vg2svg", ["-hs2"])).toMatchObject({ header: true, scale: 2 });
  expect(parseArguments("vg2svg", ["-hs=2"])).toMatchObject({ header: true, scale: 2 });
});
