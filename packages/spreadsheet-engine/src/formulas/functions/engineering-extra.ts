import { error, numericResult } from "../values.js";
import { collect, numberArg, str, textArg } from "./common.js";
import { conversionUnits } from "./conversion-units.js";
import type { FunctionImplementation, SpecialForm } from "./types.js";

type Units = readonly (readonly [name: string, factor: number, allowPrefixes?: false])[];
function unit(name: string, units: Units, prefixes: Units): readonly [number, number] | undefined {
  const direct = units.find(([key]) => name === key);
  if (direct) return [direct[1], 1];
  if (exactUnits.has(name)) return undefined;
  const prefix = prefixes.find(([key]) => name.startsWith(key));
  const found = units.find(([key]) => key === (prefix ? name.slice(prefix[0].length) : name));
  if (!found || found[2] === false) return undefined;
  const power = found[0].endsWith("2") ? 2 : found[0].endsWith("3") ? 3 : 1;
  return [found[1], (prefix?.[1] ?? 1) ** power];
}
const groups: readonly (readonly [Units, Units])[] = [
  [conversionUnits.weight_units, conversionUnits.prefixes], [conversionUnits.distance_units, conversionUnits.prefixes],
  [conversionUnits.time_units, []], [conversionUnits.pressure_units, conversionUnits.prefixes],
  [conversionUnits.force_units, conversionUnits.prefixes], [conversionUnits.energy_units, conversionUnits.prefixes],
  [conversionUnits.power_units, conversionUnits.prefixes], [conversionUnits.magnetism_units, conversionUnits.prefixes],
  [conversionUnits.liquid_units, conversionUnits.prefixes],
  [conversionUnits.information_units, [...conversionUnits.binary_prefixes, ...conversionUnits.prefixes]],
  [conversionUnits.speed_units, conversionUnits.prefixes],
  [conversionUnits.area_units, conversionUnits.prefixes]
];
// Exact unit names take precedence over prefixes in every dimension (min is minutes, not milli-inches).
const exactUnits = new Set(groups.flatMap(([units]) => units.map(([name]) => name)));
const toKelvin: Readonly<Record<string, (n: number) => number>> = {
  K: n => n, C: n => n + 273.15, F: n => (n - 32) * 5 / 9 + 273.15,
  Rank: n => n * 5 / 9, Reau: n => n * 5 / 4 + 273.15
};
const fromKelvin: Readonly<Record<string, (n: number) => number>> = {
  K: n => n, C: n => n - 273.15, F: n => (n - 273.15) * 9 / 5 + 32,
  Rank: n => n * 9 / 5, Reau: n => (n - 273.15) * 4 / 5
};
export const engineeringExtraFunctions: Readonly<Record<string, FunctionImplementation>> = {
  ...Object.fromEntries(["CONVERT", "EXCEL.CONVERT"].map(name => [name, ((args, host) => {
    const n = numberArg(args, 0, host);
    let from = textArg(args, 1, host), to = textArg(args, 2, host);
    // Excel accepts these exact pressure aliases; native names and prefixes stay unchanged.
    if (name === "EXCEL.CONVERT") {
      from = from === "p" ? "Pa" : from === "at" ? "atm" : from;
      to = to === "p" ? "Pa" : to === "at" ? "atm" : to;
    }
    const sourcePrefix = name === "EXCEL.CONVERT" ? conversionUnits.prefixes.find(([prefix]) => from === prefix + "K") : undefined;
    const destinationPrefix = name === "EXCEL.CONVERT" ? conversionUnits.prefixes.find(([prefix]) => to === prefix + "K") : undefined;
    const sourceTemperature = toKelvin[sourcePrefix ? "K" : from], destinationTemperature = fromKelvin[destinationPrefix ? "K" : to];
    if (sourceTemperature && destinationTemperature) {
      const kelvin = sourceTemperature(n * (sourcePrefix?.[1] ?? 1));
      return kelvin < 0 ? error("#NUM!") : numericResult(from === to ? n : destinationTemperature(kelvin) / (destinationPrefix?.[1] ?? 1));
    }
    for (const [units, prefixes] of groups) {
      host.tick(); const source = unit(from, units, prefixes);
      if (!source) continue;
      const destination = unit(to, units, prefixes);
      if (!destination) return error("#N/A");
      if (source[0] === 0 || destination[1] === 0) return error("#NUM!");
      return numericResult(((n * source[1]) / source[0]) * destination[0] / destination[1]);
    }
    return error("#N/A");
  }) satisfies FunctionImplementation])),
  HEXREP: (args, host) => {
    const n = numberArg(args, 0, host);
    if (n === 0) return str("0x0p+0");
    const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, n);
    const bits = view.getBigUint64(0), exponent = Number(bits >> 52n & 2047n), fraction = (bits & ((1n << 52n) - 1n)).toString(16).padStart(13, "0");
    let digits = fraction; while (digits.endsWith("0")) digits = digits.slice(0, -1);
    const power = exponent === 0 ? -1022 : exponent - 1023;
    return str(`${n < 0 ? "-" : ""}0x${exponent === 0 ? "0" : "1"}${digits ? "." + digits : ""}p${power < 0 ? "" : "+"}${power}`);
  }
};
export const engineeringExtraSpecialForms: Readonly<Record<string, SpecialForm>> = {
  INVSUMINV: (nodes, host) => {
    let count = 0, total = 0, zero = false, negative = false;
    for (const node of nodes) for (const cell of collect(host.evaluate(node, true, false, true), host)) {
      if (cell.kind === "error") return cell;
      if (cell.kind !== "number") continue;
      count++; if (cell.value < 0) { negative = true; continue; }
      if (cell.value === 0) zero = true; else total += 1 / cell.value;
    }
    return !count || negative ? error("#VALUE!") : numericResult(zero ? 0 : 1 / total);
  }
};
