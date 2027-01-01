import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { readXmlScope } from "./scopes.js";
import type { CircuitLimits, CircuitScope, SubcircuitPort } from "./types.js";

// Charge-voltage curves exposed by the public battery editor.
const batteryCurves = ["0=0.8\n10=0.95\n20=1.05\n40=1.18\n60=1.28\n80=1.38\n90=1.43\n100=1.55", "0=3.00\n5=3.30\n10=3.45\n20=3.55\n30=3.62\n40=3.68\n50=3.73\n60=3.79\n70=3.87\n80=3.97\n90=4.08\n95=4.15\n100=4.20", "0=1.00\n10=1.15\n20=1.20\n50=1.25\n80=1.30\n90=1.33\n100=1.40", "0=1.00\n10=1.15\n20=1.20\n50=1.22\n80=1.25\n90=1.28\n100=1.35", "0=1.75\n10=1.90\n20=1.95\n50=2.05\n80=2.10\n90=2.12\n100=2.15"];

export interface XmlCircuitRecords {
  records: string[][];
  scopes: CircuitScope[];
  nodes: Map<number, number[]>;
  subcircuits: Map<number, { width: number; height: number; ports: SubcircuitPort[]; content: XmlCircuitRecords }>;
}

/** XML and legacy dumps share component validation after reading their fields. */
export function xmlCircuitRecords(source: string, limits: CircuitLimits): XmlCircuitRecords {
  const root = parseXml(source, {
    maxDepth: 16, maxNodes: Math.min(65536, limits.maxElements * 16 + 128),
    maxAttributesPerElement: 64, maxAttributes: 131072, maxTextLength: limits.maxInputBytes,
    retainContent: true
  });
  if (root.name !== "cir" || root.namespace || root.text.trim()) throw new Error("expected a Falstad <cir> document");
  const models = new Map<string, XmlElement>();
  for (const model of root.children.filter(e => e.name === "ccm")) {
    const name = model.attributes.find(a => a.name === "nm")?.value;
    if (!name || models.has(name)) throw new Error("missing or duplicate subcircuit model name");
    models.set(name, model);
  }
  return readRecords(root, limits, models, [], { count: 0 });
}

function readRecords(root: XmlElement, limits: CircuitLimits, models: Map<string, XmlElement>, stack: string[], budget: { count: number }): XmlCircuitRecords {
  const nodes = new Map<number, number[]>();
  const subcircuits: XmlCircuitRecords["subcircuits"] = new Map();
  const settings = new Map(root.attributes.map(a => [a.name, a.value]));
  const records: string[][] = [["$", settings.get("f") ?? "1", settings.get("ts") ?? "0.000005", "0", "50", "5", "50", settings.get("mts") ?? "5e-11"]];
  const scopes: CircuitScope[] = [];
  const aliases: Readonly<Record<string, string>> = {
    VCVS: "212", VCCS: "213", OTA: "402",
    Scope: "403", Triac: "206", Diac: "203", SCR: "177", Triode: "173", tt: "169",
    Lamp: "181", RingCounter: "163", Timer: "165",
    TunnelDiode: "175", Varactor: "176", Latch: "168", DAC: "166", ADC: "167", mux: "184", dmux: "185", ssd: "157", SparkGap: "187", Ammeter: "370", PhaseComp: "161", VCO: "158", And: "150", Nand: "151", Or: "152", Nor: "153", Xor: "154", DFlipFlop: "155", TFlipFlop: "193", JKFlipFlop: "156", LED: "162", VarRail: "172", sw: "170", as: "159", as2: "160", pt: "174", CC2: "179", tl: "171", dd: "419", ctr: "164", aout: "211", rl: "178", Schmitt: "182", InvertingSchmitt: "183"
  };
  const relayModels = new Map<string, { flags: number; params: string[] }>();
  const zenerModels = new Map<string, string[]>();
  const mosModels = new Map<string, { flags: number; params: string[] }>();
  let elementCount = 0;
  for (const element of root.children) {
    const name = element.name;
    if (name === "ccm") continue;
    if (name === "clm") {
      const fields = new Map(element.attributes.map(a => [a.name, a.value]));
      if (element.namespace || element.children.length || [...fields.keys()].some(k => !["nm", "f", "in", "o", "if"].includes(k)))
        throw new Error("unsupported custom logic model content");
      records.push(["!", fields.get("nm") ?? "", fields.get("f") ?? "0", fields.get("in") ?? "", fields.get("o") ?? "", fields.get("if") ?? "", element.text]);
      continue;
    }
    if (name === "tm") {
      if (element.namespace || element.children.length || element.text.trim()) throw new Error("unsupported transistor model content");
      const model = new Map(element.attributes.map(a => [a.name, a.value]));
      if ([...model.keys()].some(key => !["nm", "f", "is", "ikf", "ise", "ne", "ikr", "isc", "nc", "nf", "nr", "vaf", "var", "br"].includes(key)))
        throw new Error("unsupported transistor model attribute");
      records.push(["32", model.get("nm") ?? "", model.get("f") ?? "0",
        model.get("is") ?? "1e-13", model.get("ikf") ?? "0", model.get("ise") ?? "0", model.get("ne") ?? "1.5",
        model.get("ikr") ?? "0", model.get("isc") ?? "0", model.get("nc") ?? "2", model.get("nf") ?? "1", model.get("nr") ?? "1",
        model.get("vaf") ?? "0", model.get("var") ?? "0", model.get("br") ?? "1"]);
      continue;
    }
    if (name === "rlm") {
      if (element.namespace || element.children.length || element.text.trim()) throw new Error("unsupported relay model content");
      const model = new Map(element.attributes.map(a => [a.name, a.value])), name = model.get("nm");
      if (!name || relayModels.has(name)) throw new Error("missing or duplicate relay model name");
      if ([...model.keys()].some(key => !["nm", "f", "in", "ron", "rof", "on", "of", "coR", "sw", "cs", "po", "sb", "pd"].includes(key)))
        throw new Error("unsupported relay model attribute");
      if (Number(model.get("f") ?? 0) !== 0) throw new Error("unsupported relay model flags");
      for (const key of ["cs", "sb", "pd"]) if (model.has(key) && !["0", "1"].includes(model.get(key)!))
        throw new Error(`unsupported relay model '${key}'`);
      relayModels.set(name, { flags: (model.get("cs") === "1" ? 0 : 4) | (model.get("sb") === "0" ? 0 : 2) | (model.get("pd") === "0" ? 0 : 16),
        params: [model.get("po") ?? "1", model.get("in") ?? ".2", "0", model.get("ron") ?? ".05", model.get("rof") ?? "1000000",
          model.get("on") ?? ".02", model.get("coR") ?? "20", model.get("of") ?? ".015", model.get("sw") ?? ".005", "0"] });
      continue;
    }
    if (name === "dm") {
      if (element.namespace || element.children.length || element.text.trim()) throw new Error("unsupported diode model content");
      const model = new Map(element.attributes.map(a => [a.name, a.value]));
      const name = model.get("nm");
      if (!name || zenerModels.has(name)) throw new Error("missing or duplicate diode model name");
      if ([...model.keys()].some(key => !["nm", "f", "is", "rs", "n", "bv"].includes(key))) throw new Error("unsupported diode model attribute");
      const saturation = Number(model.get("is") ?? 1.714352819e-7), resistance = Number(model.get("rs") ?? 0);
      const ideality = Number(model.get("n") ?? 2), breakdown = Number(model.get("bv") ?? 5.6);
      if (Number(model.get("f") ?? 0) !== 0 || ![saturation, resistance, ideality, breakdown].every(Number.isFinite)
        || saturation <= 0 || saturation >= .005 || resistance < 0 || ideality <= 0 || breakdown <= 0)
        throw new Error("unsupported Zener model parameters");
      const thermal = ideality * .025865, forward = thermal * Math.log1p(1 / saturation);
      zenerModels.set(name, [forward, breakdown, thermal, saturation, resistance].map(String));
      continue;
    }
    if (name === "mm") {
      if (element.namespace || element.children.length || element.text.trim()) throw new Error("unsupported MOSFET model content");
      const model = new Map(element.attributes.map(a => [a.name, a.value]));
      const name = model.get("nm");
      if (!name || mosModels.has(name)) throw new Error("missing or duplicate MOSFET model name");
      for (const key of model.keys()) {
        if (!["nm", "f", "vt", "be", "cgs", "cgd", "sb", "dsy", "bd", "bt", "sbd"].includes(key)) throw new Error(`unsupported MOSFET model attribute '${key}'`);
        if (["sb", "dsy", "bd", "bt", "sbd"].includes(key) && !["0", "1"].includes(model.get(key)!)) throw new Error(`invalid MOSFET model '${key}'`);
      }
      if (Number(model.get("f") ?? 0) !== 0) throw new Error("unsupported MOSFET model flags");
      const threshold = model.get("vt") ?? "1.5", beta = model.get("be") ?? "0.02";
      if (!Number.isFinite(Number(threshold)) || !Number.isFinite(Number(beta)) || Number(beta) <= 0) throw new Error("invalid MOSFET model channel parameters");
      const bulk = model.get("sb") !== "0", diode = bulk && model.get("bd") !== "0";
      const capacitances = [model.get("cgs") ?? "0", model.get("cgd") ?? "0"];
      if (capacitances.some(c => !Number.isFinite(Number(c)) || Number(c) < 0)) throw new Error("invalid MOSFET gate capacitance");
      const capacitive = capacitances.some(c => Number(c) > 0);
      if (capacitive && diode) throw new Error("unsupported MOSFET capacitance with body diodes");
      mosModels.set(name, {
        flags: (!bulk && model.get("dsy") === "1" ? 4 : 0) | (diode ? 32 : 0) | (diode && model.get("bt") === "1" ? 64 : 0),
        params: [threshold, beta, model.get("sb") ?? "1", diode ? model.get("sbd") ?? "0" : "0",
          ...(capacitive ? ["0", "0", "0", ...capacitances] : [])]
      });
      continue;
    }
    if (element.namespace) throw new Error(`unsupported circuit namespace on <${name}>`);
    if (name === "o") {
      if (scopes.length >= limits.maxElements) throw new Error("circuit scope limit exceeded");
      scopes.push(readXmlScope(element)); continue;
    }
    if (name === "adj") continue;
    if (++budget.count > limits.maxElements || records.length > limits.maxElements) throw new Error("circuit element limit exceeded");
    if ((element.children.length && name !== "cr" && name !== "Comparator" && name !== "nor" && name !== "Scope" && name !== "cc" && name !== "Optocoupler" && name !== "IGBT" && name !== "dar" && name !== "OTA" && name !== "Unijunction") || (element.text.trim() && name !== "rw" && name !== "ROM" && name !== "SRAM" && name !== "ins" && name !== "Battery")) throw new Error(`unsupported nested content in <${name}>`);
    const attributes = new Map(element.attributes.map(a => [a.name, a.value]));
    const get = (key: string, fallback = ""): string => {
      const value = attributes.get(key); attributes.delete(key); return value ?? fallback;
    };
    if (stack.length) {
      const local = get("nn").trim().split(" ").filter(Boolean).map(Number);
      if (!local.length && !["x", "b", "Line"].includes(name) || local.some(n => !Number.isSafeInteger(n) || n < 0))
        throw new Error("invalid subcircuit node list");
      nodes.set(elementCount, local);
    }
    const coordinates = get("x").trim().split(" ").filter(Boolean);
    if (coordinates.length !== 4) throw new Error(`invalid coordinates on <${name}>`);
    let flags = get("f", name === "IGBT" || name === "dar" || name === "OTA" ? "1" : name === "RelayContact" ? "4" : name === "Ammeter" || name === "Battery" ? "3" : name === "Triode" || name === "Triac" ? "2" : name === "SCR" ? "3" : "0");
    const flagValue = Number(flags);
    if (!Number.isSafeInteger(flagValue) || flagValue < 0) throw new Error(`invalid flags on <${name}>`);
    let params: string[];
    if (name === "Unijunction") {
      budget.count += 7;
      if (budget.count > limits.maxElements) throw new Error("circuit element limit exceeded");
      if (element.children.length > 1) throw new Error("invalid unijunction saved state");
      let saved = "0";
      for (const child of element.children) {
        const fields = new Map(child.attributes.map(a => [a.name, a.value]));
        if (child.name !== "c" || child.namespace || child.children.length || child.text.trim()
          || fields.get("ix") !== "5" || [...fields.keys()].some(key => key !== "ix" && key !== "vd"))
          throw new Error("invalid unijunction saved state");
        saved = fields.get("vd") ?? "0";
      }
      params = [saved];
    } else if (name === "OTA") {
      budget.count += 18;
      if (budget.count > limits.maxElements) throw new Error("circuit element limit exceeded");
      const saved = new Map<number, Map<string, string>>();
      for (const child of element.children) {
        const fields = new Map(child.attributes.map(a => [a.name, a.value])), index = Number(fields.get("ix"));
        if (child.name !== "t" || child.namespace || child.children.length || child.text.trim() || !Number.isInteger(index) || index < 2 || index > 17
          || saved.has(index) || [...fields.keys()].some(key => !["ix", "vBC", "vBE", "be"].includes(key)))
          throw new Error("invalid OTA saved state");
        saved.set(index, fields);
      }
      params = [get("nv", "-9"), get("pv", "9"), ...Array.from({ length: 16 }, (_, pin) => pin + 2)
        .flatMap(index => [saved.get(index)?.get("vBC") ?? "0", saved.get(index)?.get("vBE") ?? "0", saved.get(index)?.get("be") ?? "100"])];
    } else if (name === "dar") {
      budget.count += 2;
      if (budget.count > limits.maxElements) throw new Error("circuit element limit exceeded");
      const saved = new Map<number, Map<string, string>>();
      for (const child of element.children) {
        const fields = new Map(child.attributes.map(a => [a.name, a.value])), index = Number(fields.get("ix"));
        if (child.name !== "t" || child.namespace || child.children.length || child.text.trim() || ![0, 1].includes(index)
          || !fields.has("ix") || saved.has(index) || [...fields.keys()].some(key => !["ix", "vBC", "vBE", "be"].includes(key)))
          throw new Error("invalid Darlington saved state");
        saved.set(index, fields);
      }
      params = [get("pnp", "1"), ...[0, 1].flatMap(index => [saved.get(index)?.get("vBC") ?? "0", saved.get(index)?.get("vBE") ?? "0", saved.get(index)?.get("be") ?? "100"])];
    } else if (name === "IGBT") {
      budget.count += flagValue & 2 ? 3 : 2;
      if (budget.count > limits.maxElements) throw new Error("circuit element limit exceeded");
      const saved = new Map<string, string>(), seen = new Set<string>();
      for (const child of element.children) {
        const fields = new Map(child.attributes.map(a => [a.name, a.value]));
        const keys = child.name === "f" ? ["vG", "vS", "vD"] : child.name === "t" ? ["vBC", "vBE"] : [];
        if (!keys.length || child.namespace || child.children.length || child.text.trim() || seen.has(child.name)
          || fields.get("ix") !== (child.name === "f" ? "0" : "1") || [...fields.keys()].some(key => key !== "ix" && !keys.includes(key)))
          throw new Error("invalid IGBT saved state");
        seen.add(child.name);
        for (const key of keys) saved.set(key, fields.get(key) ?? "0");
      }
      params = [get("vt", "5"), get("be", "5"), get("pb", ".5"), get("tt", "0"), get("cge", "0"), get("cgc", "0"),
        ...["vG", "vS", "vD", "vBC", "vBE"].map(key => saved.get(key) ?? "0")];
    } else if (name === "Optocoupler") {
      budget.count += 3;
      if (budget.count > limits.maxElements) throw new Error("circuit element limit exceeded");
      if (get("dmo", "default") !== "default") throw new Error("unsupported optocoupler diode model");
      let vbe = "0", vbc = "0";
      if (element.children.length > 1) throw new Error("invalid optocoupler saved state");
      for (const child of element.children) {
        const fields = new Map(child.attributes.map(a => [a.name, a.value]));
        if (child.name !== "t" || child.namespace || child.children.length || child.text.trim() || fields.get("ix") !== "2"
          || [...fields.keys()].some(k => !["ix", "vBE", "vBC"].includes(k))) throw new Error("invalid optocoupler saved state");
        vbe = fields.get("vBE") ?? "0"; vbc = fields.get("vBC") ?? "0";
      }
      params = [get("ctr", "1"), vbc, vbe];
    } else if (name === "LEDArray") params = [get("sx", "8"), get("sy", "8")];
    else if (name === "cl") params = [get("mo"), get("hv", "5")];
    else if (name === "cc") {
      const modelName = get("mo"), model = models.get(modelName);
      if (!model) throw new Error(`unknown subcircuit model '${modelName}'`);
      if (stack.includes(modelName) || stack.length >= 16) throw new Error("recursive subcircuit model");
      const fields = new Map(model.attributes.map(a => [a.name, a.value]));
      if (model.namespace || model.text.trim() || [...fields.keys()].some(k => !["nm", "f", "sx", "sy", "bcs"].includes(k))
        || Number(fields.get("f") ?? 0) !== 0 || !["0", "1"].includes(fields.get("bcs") ?? "0")) throw new Error("unsupported subcircuit model content");
      const width = Number(fields.get("sx")), height = Number(fields.get("sy"));
      if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 1024)) throw new Error("invalid subcircuit dimensions");
      const ports: SubcircuitPort[] = model.children.filter(e => e.name === "ext").map(port => {
        const fields = new Map(port.attributes.map(a => [a.name, a.value]));
        const node = Number(fields.get("nd")), side = Number(fields.get("sd")), position = Number(fields.get("ps"));
        if (port.namespace || port.children.length || port.text.trim() || [...fields.keys()].some(k => !["nm", "nd", "sd", "ps"].includes(k))
          || !Number.isSafeInteger(node) || node < 0 || !Number.isInteger(side) || side < 0 || side > 3
          || !Number.isInteger(position) || position < 0 || position >= (side < 2 ? width : height)) throw new Error("invalid subcircuit port");
        return { label: fields.get("nm") ?? "", node, side, position };
      });
      if (!ports.length || ports.length > limits.maxNodes) throw new Error("subcircuit port limit exceeded");
      const children = model.children.filter(e => e.name !== "ext");
      const seen = new Set<number>();
      for (const saved of element.children) {
        const index = Number(saved.attributes.find(a => a.name === "ix")?.value), original = children[index];
        if (!Number.isInteger(index) || !original || saved.name !== original.name || saved.namespace || seen.has(index)) throw new Error("invalid subcircuit saved state");
        seen.add(index);
        const attributes = new Map(original.attributes.map(a => [a.name, a]));
        for (const attribute of saved.attributes) if (attribute.name !== "ix") {
          if (["x", "nn", "mo"].includes(attribute.name)) throw new Error("subcircuit saved state changes topology");
          attributes.set(attribute.name, attribute);
        }
        children[index] = { ...original, attributes: [...attributes.values()], children: saved.children.length ? saved.children : original.children,
          text: saved.text.trim() ? saved.text : original.text };
      }
      subcircuits.set(elementCount, { width, height, ports, content: readRecords({ ...root, attributes: root.attributes.filter(a => ["ts", "f"].includes(a.name)), children }, limits, models, [...stack, modelName], budget) });
      params = [modelName];
    } else if (name === "VCVS" || name === "VCCS") params = [get("ic", "2"), get("ex", ".1*(a-b)")];
    else if (name === "cv" || name === "ci") params = [get("ex", name === "cv" ? "v(in)" : ".001*v(in)")];
    else if (["w", "g", "O", "b", "Line", "VCO", "PhaseComp", "TunnelDiode", "Timer"].includes(name)) {
      params = [];
      if (name === "g") get("sy");
      if (name === "O") get("sc");
    } else if (name === "Scope") {
      if (element.children.length !== 1 || element.children[0]!.name !== "o") throw new Error("invalid embedded scope content");
      if (scopes.length >= limits.maxElements) throw new Error("circuit scope limit exceeded");
      scopes.push(readXmlScope(element.children[0]!, elementCount));
      params = [];
    } else if (name === "FullAdder" || name === "HalfAdder") {
      params = [name === "FullAdder" ? get("bi", "4") : "1", name === "FullAdder" ? get("bo", "0") : "0"];
    } else if (name === "dcmp") {
      const bits = get("bi", "4");
      params = [bits, get("bo", "0"), ...Array.from({ length: 3 }, (_, pin) => get(`v${2 * Number(bits) + pin}`, "0"))];
    } else if (name === "ins") params = [get("bw", "4"), get("si", "14"), element.text];
    else if (name === "bli") params = [get("bw", "4"), get("va", "0"), get("p", "0")];
    else if (name === "bs") params = [get("bi", "4"), get("bpo", "1")];
    else if (name === "WattmeterTrue") params = [get("w", "0"), get("meter", "0")];
    else if (name === "Triac") params = [get("ti", ".01"), get("hi", ".0082"), get("cr", "100"), get("st", "false")];
    else if (name === "Diac") params = [get("ron", "500"), get("roff", "100000000"), get("bd", "30"), get("hc", ".01")];
    else if (name === "Fuse") params = [get("re", ".0613"), get("i2", "6.73"), get("he", "0"), get("bl", "false")];
    else if (name === "Battery") {
      const chemistry = Number(get("bt", "1")), initial = get("isoc", "1");
      if (!Number.isInteger(chemistry) || chemistry < -1 || chemistry >= batteryCurves.length) throw new Error("unsupported battery chemistry");
      if (chemistry !== -1 && element.text.trim()) throw new Error("unexpected built-in battery curve");
      const curve = chemistry === -1 ? element.text.trim() : batteryCurves[chemistry]!;
      const points = curve.split("\n").filter(line => line.trim()).flatMap(line => {
        const pair = line.trim().split("=");
        if (pair.length !== 2 || pair.some(value => !value.trim() || !Number.isFinite(Number(value)))) throw new Error("invalid battery voltage table");
        return [String(Number(pair[0]) / 100), pair[1]!.trim()];
      });
      params = [get("r0", ".01"), get("r1", ".02"), get("c1", "2000"), get("cap", "2"), initial, get("soc", initial), String(chemistry), ...points];
    }
    else if (name === "Lamp") params = [get("te", "300"), get("np", "100"), get("nv", "120"), get("wa", ".4"), get("co", ".4")];
    else if (name === "SCR") {
      params = ["0", "0", get("tr", ".01"), get("ho", ".0082"), get("gr", "50")];
    }
    else if (name === "Triode") params = [get("mu", "93"), get("kg", "680")];
    else if (name === "rw") params = [element.text.trim()];
    else if (name === "ThreePhaseMotor") params = [get("rs", ".435"), get("rr", ".816"), get("ls", ".0294"), get("lr", ".0297"), get("lm", ".0287"), get("b", ".05"), get("j", "1")];
    else if (name === "DCMotor") params = [get("in", ".5"), get("rs", "1"), get("k", ".15"), get("kb", ".15"), get("j", ".02"), get("b", ".05"), get("gr", "1"), get("ta", "0")];
    else if (name === "RelayCoil") params = [get("lb", "label"), get("in", ".2"), get("ci", "0"), get("oc", ".02"), get("cr", "20"), get("ofc", ".015"), get("swt", ".005"), get("tp", "0"), get("st", "0"), get("sp", "0")];
    else if (name === "RelayContact") params = [get("lb", "label"), get("ron", ".05"), get("roff", "1000000"), get("ip", "0")];
    else if (name === "rl") {
      const name = get("mo", "default"), model = relayModels.get(name);
      if (!model && name !== "default") throw new Error(`unsupported relay model '${name}'`);
      flags = String(model?.flags ?? 22);
      params = [...(model?.params ?? ["1", ".2", "0", ".05", "1000000", ".02", "20", ".015", ".005", "0"])];
      params[2] = get("i", "0"); params[9] = get("ip", "0");
    } else if (name === "Comparator" || name === "nor") {
      let saved = "0";
      if (element.children.length > 1) throw new Error(`invalid ${name === "nor" ? "Norton" : "comparator"} saved state`);
      for (const child of element.children) {
        const state = new Map(child.attributes.map(a => [a.name, a.value]));
        if (child.name !== "a" || child.namespace || child.children.length || child.text.trim()
          || state.get("ix") !== (name === "nor" ? "3" : "0") || [...state.keys()].some(key => !["ix", "vd"].includes(key)))
          throw new Error(`unsupported ${name === "nor" ? "Norton" : "comparator"} saved state`);
        saved = state.get("vd") ?? "0";
      }
      params = [saved];
    } else if (name === "AM") params = [get("cf", "1000"), get("sf", "40"), get("mv", "5")];
    else if (name === "FM") params = [get("cf", "800"), get("sf", "40"), get("mv", "5"), get("dv", "200")];
    else if (name === "aout") params = [get("du", "1"), get("sa", "8000"), get("la", "1")];
    else if (name === "tl") params = [get("de", "1"), get("im", "75"), get("wi", "0")];
    else if (name === "tt") params = [get("in", "4"), get("ra", "1"), get("c0", "0"), get("c1", "0"), get("c2", "0"), get("co", ".99")];
    else if (name === "T") params = [get("in", "4"), get("ra", "1"), get("c0", "0"), get("c1", "0"), get("co", ".999"), get("isat", "0"), get("wi", "32")];
    else if (name === "CC2") params = [get("ga", "1")];
    else if (name === "Gyrator") params = [get("r", "1000"), get("wi", "32")];
    else if (name === "pt") {
      params = [get("ma", "1000"), get("po", "0.5")]; get("sl");
    } else if (name === "M") params = [get("th", "2.5")];
    else if (name === "dd") { params = [get("bc", "4"), get("dm", "0"), get("bo", "0")]; get("bi"); }
    else if (name === "ROM" || name === "SRAM") {
      const empty = get("em", "0");
      if (!["0", "1"].includes(empty)) throw new Error(`invalid ${name} empty-memory flag`);
      get("bi"); params = [get("ab", "4"), get("db", "4"), element.text, get("bo", "0")];
    }
    else if (name === "ADC" || name === "DAC") params = [get("bi", "4")];
    else if (name === "mux" || name === "dmux") params = [get("se", "2"), get("im", "0"), get("dw", "4"), get("bo", "0")];
    else if (name === "ssd") { params = [get("ba", "7"), get("ex", "0"), get("di", "0")]; get("bi"); }
    else if (name === "SevenSegDecoder") params = [get("bi", "4"), get("sgt", "0")];
    else if (name === "SeqGen") params = [get("bc", "8"), get("dt", "0"), get("hv", "5")];
    else if (name === "SipoShift" || name === "PisoShift") params = [get("bi", "8"), get("dt", "0"), name === "PisoShift" ? get("v2", "0") : "0"];
    else if (name === "Latch") {
      const bits = get("bi", "4"), count = Number(bits);
      if (!Number.isInteger(count) || count < 1 || count > 32) throw new Error("latch bit count must be 1..32");
      params = [bits, ...Array.from({ length: count }, (_, bit) => get(`v${count + bit}`, "0")), get("bo", "0")];
    }
    else if (name === "ctr2") {
      const bits = get("bi", "4"), count = Number(bits);
      if (!Number.isInteger(count) || count < 1 || count > 32) throw new Error("loadable counter bit count must be 1..32");
      params = [bits, get("mo", "0"), get("bo", "0"), ...Array.from({ length: count }, (_, bit) => get(`v${bit}`, "0"))];
    }
    else if (name === "RingCounter") {
      const bits = get("bi", "10"), count = Number(bits);
      if (!Number.isInteger(count) || count < 2 || count > 16) throw new Error("decade output count must be 2..16");
      params = [bits, ...Array.from({ length: count }, (_, bit) => get(`v${bit + 2}`, "0"))];
    }
    else if (name === "ctr") {
      const bits = get("bi", "4"), count = Number(bits);
      if (!Number.isInteger(count) || count < 1 || count > 32) throw new Error("counter bit count must be 1..32");
      params = [bits, ...Array.from({ length: count }, (_, bit) => get(`v${bit + 2}`, "0")), get("in", "false"), get("mo", "0"), get("bo", "0")];
    }
    else if (name === "r") params = [get("r", "1000")];
    else if (name === "ThermistorNTC") {
      params = [get("r25", "10000"), get("r50", "3605"), get("mnt", "-40"), get("mxt", "150"), get("ps", ".34")]; get("st");
    }
    else if (name === "m") params = [get("ron", "100"), get("rof", "16000"), get("do", "0"), get("to", "1e-8"), get("mo", "1e-10")];
    else if (name === "c" || name === "pc") {
      // vd is the saved internal voltage; iv is the voltage restored on Reset.
      params = [get("c", "0.00001"), get("vd", "0"), get("iv", "0.001"), get("sr", "0")];
      if (name === "pc") params.push(get("mv", "1"));
    } else if (name === "cr") {
      params = [get("pc", "2.87e-11"), get("sc", "1e-13"), get("in", "0.0025"), get("r", "6.4"), "0", "0", "0"];
      const seen = new Set<number>();
      for (const child of element.children) {
        const state = new Map(child.attributes.map(a => [a.name, a.value]));
        const index = Number(state.get("ix") ?? -1), field = index === 2 ? "i" : "vd";
        if (child.namespace || child.children.length || child.text.trim() || ![0, 1, 2].includes(index)
          || child.name !== (index === 2 ? "l" : "c") || seen.has(index)
          || [...state.keys()].some(key => key !== "ix" && key !== field))
          throw new Error("unsupported crystal internal state");
        seen.add(index); params[4 + index] = state.get(field) ?? "0";
      }
    } else if (name === "l") {
      params = [get("l", "1"), get("i", "0"), get("ic", "0"), get("isat", "0")];
    } else if (name === "v" || name === "R" || name === "A" || name === "VarRail") {
      params = [get("wf", name === "VarRail" ? "7" : name === "A" ? "1" : "0"), get("fr", name === "VarRail" ? "0" : "40"), get("maxv", "5"), get("bias", "0"), get("phaseShift", "0"), get("dutyCycle", "0.5"), get("ir", "0")];
      if (name === "VarRail") get("st");
    } else if (name === "sw") params = [get("mi", "20"), get("ma", "4000"), get("mv", "5"), get("sw", "0.1")];
    else if (name === "i") params = [get("cu", "0.01")];
    else if (name === "s" || name === "L") {
      params = [get("p", "0"), get("mm", "false")];
      if (name === "L") params.push(get("hi", "5"), get("lo", "0"));
    } else if (name === "S") {
      params = [get("p", "0"), get("mm", "false"), get("li", "0"), get("th", "2")];
    } else if (name === "as" || name === "as2") params = [get("ron", "20"), get("roff", "10000000000"), get("th", "2.5")];
    else if (name === "Schmitt" || name === "InvertingSchmitt")
      params = [get("slr", ".5"), get("lt", "1.66"), get("ut", "3.33"), get("lon", "5"), get("loff", "0")];
    else if (name === "I") params = [get("sl", "0.5"), get("hi", "5")];
    else if (name === "DFlipFlop" || name === "TFlipFlop" || name === "JKFlipFlop") {
      const saved = get(name === "JKFlipFlop" ? "v3" : "v1");
      // A new XML JK device initially leaves both outputs low; an explicitly
      // saved output initializes its complement before the first solve.
      params = [saved || "0", !saved && name === "JKFlipFlop" ? "0" : Number(saved || "0") > 2.5 ? "0" : "5"];
    }
    else if (["And", "Nand", "Or", "Nor", "Xor", "Xnor"].includes(name)) params = [get("in", "2"), get("o", "0"), "5", get("pd", "0")];
    else if (name === "z") {
      const model = get("mo", "default-zener"), custom = zenerModels.get(model);
      if (!custom && model !== "default-zener") throw new Error(`unsupported Zener model '${model}'`);
      params = custom ?? ["0.805904783", "5.6", "0.05173", "1.714352819e-7", "0"];
    }
    else if (name === "d") params = [get("mo", "default")];
    else if (name === "Varactor") params = [get("mo", "default"), get("ca", "0"), get("ba", "4e-12")];
    else if (name === "t") {
      // Old lowercase names were reversed. Canonical names take precedence,
      // as confirmed by immediate exports from the live public importer.
      params = [get("pn", "1"), get("vBC", get("vbe", "0")), get("vBE", get("vbc", "0")), get("be", "100"), get("mo", "default")];
    }
    else if (name === "j") {
      const model = get("mo");
      params = [get("vt", "-4"), get("be", "0.00125")];
      if (model) {
        if (model !== "default-jfet") throw new Error(`unsupported JFET model '${model}'`);
        params = ["-4", "0.00125"];
      }
      get("vG"); get("vS"); get("vD");
    }
    else if (name === "f") {
      const model = get("mo");
      params = [get("vt", "1.5"), get("be", "0.02")];
      if (model) {
        const custom = mosModels.get(model);
        if (!custom && !["default", "default-body", "default-nodiode", "default-digital"].includes(model)) throw new Error(`unsupported MOSFET model '${model}'`);
        // Named models supersede the numeric parameters and old model bits.
        flags = String((flagValue & ~100) | (custom?.flags ?? (model === "default-digital" ? 4 : model === "default-body" ? 96 : model === "default" ? 32 : 0)));
        params = custom?.params ?? ["1.5", "0.02"];
      }
      const saved = [get("vG", "0"), get("vS", "0"), get("vD", "0")];
      if (saved.some(value => Number(value) !== 0) || params.length > 7)
        params = [params[0]!, params[1]!, params[2] ?? "1", params[3] ?? "0", ...saved, ...params.slice(7)];
    }
    else if (name === "LED") {
      params = [get("mo", "default-led"), get("cr", "1"), get("cg", "0"), get("cb", "0"), get("mbc", ".01")];
    } else if (name === "a") {
      params = [get("ma", "15"), get("mi", "-15"), get("ga", "100000"), get("vd", "0")];
    } else if (name === "SparkGap") {
      params = [get("on", "1000"), get("of", "1000000000"), get("br", "1000"), get("ho", ".001")];
    } else if (name === "Ammeter") {
      params = [get("me", "0"), get("lb")]; get("sc");
    } else if (name === "x") params = [get("si", "16"), get("te")];
    else if (name === "ln") params = [get("te")];
    else if (name === "p") {
      params = [get("re", "0"), get("lb")]; get("sc");
      if (Number(get("me", "0")) !== 0) throw new Error("unsupported probe measurement 'me'");
    } else throw new Error(`unsupported XML element <${name}>`);
    if (attributes.size) throw new Error(`unsupported attribute '${attributes.keys().next().value}' on <${name}>`);
    records.push([Object.hasOwn(aliases, name) ? aliases[name]! : name, ...coordinates,
      name === "LED" ? String(flagValue + (flagValue & 2 ? 0 : 2)) : flags, ...params]);
    elementCount++;
  }
  return { records, scopes, nodes, subcircuits };
}
