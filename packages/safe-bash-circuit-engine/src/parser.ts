import { parseExpression, type CircuitExpression } from "./expression.js";
import { readLegacyScope } from "./scopes.js";
import { xmlCircuitRecords, type XmlCircuitRecords } from "./xml.js";
import { circuitLimits, type Circuit, type CircuitElement, type CircuitLimits, type ElementKind } from "./types.js";

const kinds: Readonly<Record<string, ElementKind>> = {
  "212": "controlled-voltage", "213": "controlled-current", cv: "controlled-voltage", ci: "controlled-current",
  "405": "led-matrix", LEDArray: "led-matrix", "208": "custom-logic", cl: "custom-logic", SeqGen: "sequence-generator", "402": "subcircuit", dar: "subcircuit", IGBT: "subcircuit", Optocoupler: "subcircuit", Unijunction: "subcircuit", cc: "subcircuit", ins: "instruction-display", FullAdder: "adder", HalfAdder: "adder", bli: "bus-input", bs: "bus-splitter", dcmp: "digital-comparator",
  "206": "triac", "203": "diac", "177": "scr", "173": "triode", "169": "tapped-transformer",
  "427": "three-phase-motor", ThreePhaseMotor: "three-phase-motor", DCMotor: "dc-motor", "425": "relay-coil", RelayCoil: "relay-coil", "426": "relay-contact", RelayContact: "relay-contact", Battery: "battery", Fuse: "fuse", "181": "lamp", WattmeterTrue: "wattmeter",
  w: "wire", rw: "wire", g: "ground", r: "resistor", ThermistorNTC: "resistor", m: "memristor", c: "capacitor", pc: "capacitor", l: "inductor", T: "transformer", cr: "crystal", Gyrator: "gyrator",
  v: "voltage", R: "rail", A: "rail", n: "rail", "172": "rail", "170": "sweep", i: "current", s: "switch", S: "switch", O: "probe", p: "probe", "211": "audio-output", x: "text", b: "box", Line: "line", "423": "line", ln: "label", "207": "label",
  "187": "spark-gap", "370": "ammeter", "200": "am-source", AM: "am-source", "201": "fm-source", FM: "fm-source", "403": "scope", Comparator: "comparator", nor: "norton", "182": "schmitt", "183": "schmitt", "178": "relay", "171": "transmission-line", "174": "potentiometer", "179": "current-conveyor", "159": "analog-switch", "160": "analog-switch", d: "diode", z: "diode", "176": "diode", "175": "diode", "162": "led", a: "opamp", f: "mosfet", j: "jfet", L: "logic-input", M: "logic-output", I: "inverter",
  "150": "and", "151": "nand", "152": "or", "153": "nor", "154": "xor", Xnor: "xnor", "155": "flip-flop", "193": "flip-flop", "156": "flip-flop", "158": "vco", "161": "phase-comparator", "165": "timer", "163": "decade", ctr2: "loadable-counter", "164": "binary-counter", "168": "latch", "419": "decimal-display", ROM: "rom", SRAM: "sram", SipoShift: "shift-register", PisoShift: "shift-register", "166": "dac", "167": "adc", "184": "multiplexer", "185": "demultiplexer", "157": "segment-display", SevenSegDecoder: "segment-decoder", t: "transistor"
};

function tokens(line: string): string[] {
  const result: string[] = [];
  let start = -1;
  for (let i = 0; i <= line.length; i++) {
    if (i === line.length || [9, 13, 32].includes(line.charCodeAt(i))) {
      if (start >= 0) result.push(line.slice(start, i));
      start = -1;
    } else if (start < 0) start = i;
  }
  return result;
}

export function parseCircuit(source: string, options: Partial<CircuitLimits> = {}): Circuit {
  const limits = circuitLimits(options);
  if (source.length > limits.maxInputBytes || new TextEncoder().encode(source).length > limits.maxInputBytes)
    throw new Error("circuit input byte limit exceeded");
  const xml = source.trimStart().startsWith("<");
  return parseRecords(xml ? xmlCircuitRecords(source, limits) : { records: source.split("\n").map(tokens), scopes: [], nodes: new Map(), subcircuits: new Map() }, limits, xml);
}

function parseRecords(parsed: XmlCircuitRecords, limits: CircuitLimits, xml: boolean): Circuit {
  const elements: CircuitElement[] = [];
  let timeStep = 5e-6, minimumTimeStep = 5e-11, displayFlags = 1, hasHeader = xml, internalElements = 0;
  const { records, scopes } = parsed;
  const legacyScopes: { words: string[]; embeddedElement?: number }[] = [];
  const transistorModels = new Map<string, number[]>();
  const logicModels = new Map<string, NonNullable<CircuitElement["customLogic"]>>();
  const decode = (value: string): string => {
    if (xml) return value;
    let result = "";
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== "\\" || i + 1 === value.length) result += value[i];
      else {
        const c = value[++i]!;
        result += c === "s" ? " " : c === "n" ? "\n" : c === "r" ? "\r" : c === "p" ? "+" : c === "q" ? "=" : c === "h" ? "#" : c === "a" ? "&" : c;
      }
    }
    return result;
  };
  for (const [index, words] of records.entries()) {
    let type = words[0];
    // Older dumps can encode component and adjustment names as decimal character codes.
    if (!xml && type && [...type].every(character => character >= "0" && character <= "9")) {
      const code = Number(type), character = String.fromCharCode(code);
      if (code < 128 && (Object.hasOwn(kinds, character) || ["o", "h", "&", "%", "?", "B"].includes(character))) type = character;
    }
    if (!type || type.startsWith("#")) continue;
    const fail = (message: string): never => { throw new Error(`${xml ? "XML record" : "line"} ${index + 1}: ${message}`); };
    const number = (position: number, fallback?: number): number => {
      if (words[position] === undefined && fallback !== undefined) return fallback;
      const value = Number(words[position]);
      if (!Number.isFinite(value)) fail(`expected finite number at field ${position + 1}`);
      return value;
    };
    if (type === "!") {
      const name = decode(words[1] ?? ""), inputs = decode(words[3] ?? "").split(","), outputs = decode(words[4] ?? "").split(",");
      if (!name || logicModels.has(name)) fail("missing or duplicate custom logic model name");
      if (logicModels.size >= limits.maxElements) fail("circuit model limit exceeded");
      if (number(2, 0) !== 0 || words.length !== 7) fail("unsupported custom logic model flags or fields");
      if (inputs.length + outputs.length > limits.maxNodes) fail("custom logic pin limit exceeded");
      if ([...inputs, ...outputs].some(label => !label || label.length > 64)) fail("invalid custom logic pin label");
      for (const character of [...inputs, ...outputs].join("")) {
        const code = character.codePointAt(0)!;
        if ((code < 32 && ![9, 10, 13].includes(code)) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff)
          fail("custom logic label contains a character invalid in XML");
      }
      const definition = decode(words[6]!);
      if (definition.length > limits.maxDelaySamples) fail("custom logic rule limit exceeded");
      const rules: (readonly [string, string])[] = [];
      for (const line of definition.split("\n")) {
        const rule = [...line].filter(c => c.trim()).join("");
        if (!rule) continue;
        const [pattern, output, extra] = rule.split("=");
        if (!pattern || output === undefined || extra !== undefined || pattern.length < inputs.length
          || pattern.length > inputs.length + outputs.length || output.length !== outputs.length) fail("invalid custom logic rule width");
        const letters = new Set([...pattern!].filter(c => c >= "A" && c <= "Z" || c >= "a" && c <= "z"));
        if ([...pattern!].some(c => !"01?+-".includes(c) && !letters.has(c))
          || [...output!].some(c => !"01_".includes(c) && !letters.has(c))) fail("invalid custom logic rule symbol");
        rules.push(Object.freeze([pattern!, output!]));
      }
      logicModels.set(name, Object.freeze({ inputs: Object.freeze(inputs), outputs: Object.freeze(outputs), rules: Object.freeze(rules), triState: rules.some(([, output]) => output.includes("_")) }));
      continue;
    }
    if (type === "32") {
      const name = words[1];
      if (!name || transistorModels.has(name)) fail("missing or duplicate transistor model name");
      if (transistorModels.size >= limits.maxElements) fail("circuit model limit exceeded");
      if (number(2, 0) !== 0 || words.length > 15) fail("unsupported transistor model flags or fields");
      if ([4, 5, 7, 8].some(field => number(field, 0) !== 0)) fail("unsupported transistor model high injection or leakage");
      const saturation = number(3, 1e-13), nf = number(10, 1), nr = number(11, 1), vaf = number(12, 0), reverseEarly = number(13, 0), reverseBeta = number(14, 1);
      if ([saturation, nf, nr, reverseBeta, number(6, 1.5), number(9, 2)].some(value => value <= 0)
        || vaf < 0 || reverseEarly < 0) fail("invalid transistor model parameters");
      transistorModels.set(name!, [saturation, nf, nr, vaf, reverseEarly, reverseBeta]);
      continue;
    }
    if (type === "$") {
      displayFlags = number(1);
      if (!Number.isSafeInteger(displayFlags) || displayFlags < 0) fail("invalid circuit display flags");
      timeStep = number(2);
      if (timeStep <= 0 || timeStep > 1) fail("time step must be between 0 and 1 second");
      minimumTimeStep = number(7, 5e-11);
      if (minimumTimeStep <= 0 || minimumTimeStep > 1) fail("minimum time step must be between 0 and 1 second");
      hasHeader = true;
      continue;
    }
    if (type === "o") {
      if (legacyScopes.length >= limits.maxElements) fail("circuit scope limit exceeded");
      legacyScopes.push({ words }); continue;
    }
    // Sliders and viewport metadata carry no circuit branches.
    if (["h", "&", "%", "?", "B"].includes(type)) continue;
    const kind = Object.hasOwn(kinds, type) ? kinds[type] : undefined;
    if (!kind) fail(`unsupported element '${type}'`);
    if (words.length < 6) fail("missing coordinates or flags");
    if (elements.length + internalElements >= limits.maxElements) fail("circuit element limit exceeded");
    const coordinates = [number(1), number(2), number(3), number(4)];
    if (coordinates.some(value => !Number.isInteger(value) || Math.abs(value) > 1_000_000)) fail("invalid coordinates");
    const flags = number(5);
    if (!Number.isSafeInteger(flags) || flags < 0) fail("invalid flags");
    let params: number[] = [], label = "";
    let expression: CircuitExpression | undefined;
    const custom = parsed.subcircuits.get(elements.length);
    let customLogic: CircuitElement["customLogic"];
    let builtIn: CircuitElement["subcircuit"];
    const internal = (kind: CircuitElement["kind"], type: string, params: number[], localNodes: number[]): CircuitElement =>
      Object.freeze({ kind, type, params: Object.freeze(params), localNodes: Object.freeze(localNodes),
        start: [0, 0] as const, end: [64, 0] as const, flags: 0, label: "", line: index + 1 });

    if (kind === "custom-logic") {
      label = decode(words[6] ?? "");
      customLogic = logicModels.get(label);
      if (!customLogic) fail(`unknown custom logic model '${label}'`);
      if (flags & ~7171) fail("unsupported custom logic flags");
      const high = xml ? number(7, 5) : 5;
      if (high <= 0) fail("custom logic high voltage must be positive");
      const count = customLogic!.outputs.length;
      if (!xml && words.length !== 7 + count) fail("invalid custom logic saved output count");
      params = [high, ...Array.from({ length: count }, (_, pin) => xml ? 0 : number(7 + pin))];
    } else if (type === "Unijunction") {
      if (flags & ~7175) fail("unsupported unijunction flags");
      if (!xml) fail("unsupported legacy unijunction record");
      params = [number(6, 0)];
      // Public child-state exports and loaded terminal measurements identify
      // a diode, two base resistances and a nonlinear feedback conductance.
      displayFlags |= 64;
      builtIn = Object.freeze({ width: 1, height: 2,
        ports: Object.freeze([1, 2, 3].map(node => Object.freeze({ node, label: "", side: 2, position: 0 }))),
        circuit: Object.freeze({ timeStep, elements: Object.freeze([
          internal("diode", "d", [.805904783, 0, 0, 0, .046557, 2.13e-11], [1, 4]),
          internal("voltage", "v", [0, 40, 0, 0, 0, .5, 38.15], [7, 2]),
          Object.freeze({ ...internal("ammeter", "UJTCurrent", [0], [4, 5]), label: "emitter" }),
          Object.freeze({ ...internal("controlled-voltage", "cv", [0], [0, 6]), expression: parseExpression("1000*i(emitter)") }),
          internal("resistor", "r", [2518], [3, 5]),
          Object.freeze({ ...internal("controlled-current", "213", [6], [5, 7, 5, 7, 6, 0, 7, 5]),
            expression: parseExpression(".00028*(a-b)+.00575*(c-d)*(e-f)") }),
          Object.freeze({ ...internal("capacitor", "c", [35e-12, params[0]!, 0, 0], [5, 7]), flags: 2 })
        ]) }) });
    } else if (type === "402") {
      if (flags & ~7175) fail("unsupported OTA flags");
      // Differential pair and current mirrors reconstructed from exposed
      // child junction voltages and independent five-terminal load controls.
      const network = [[1, 4, 6, 7], [1, 7, 4, 14], [1, 7, 7, 14], [1, 2, 8, 6], [1, 1, 9, 6],
        [-1, 10, 8, 15], [-1, 10, 10, 15], [-1, 8, 12, 10], [-1, 11, 9, 15], [-1, 11, 11, 15],
        [-1, 9, 5, 11], [1, 13, 13, 14], [1, 13, 12, 14], [1, 12, 5, 13], [1, 3, 3, 2], [1, 3, 3, 1]] as const;
      if (xml) params = [number(6, -9), number(7, 9), ...network.flatMap((_, pin) =>
        [number(8 + pin * 3, 0), number(9 + pin * 3, 0), number(10 + pin * 3, 100)])];
      else {
        const children = words.slice(6).map(record => record.split("_"));
        if (children.length !== 18 || children.some((child, pin) => child.length !== (pin < 2 ? 7 : 5)
          || child.some(value => !value || !Number.isFinite(Number(value))) || Number(child[0]) !== 0)) fail("invalid OTA child records");
        const values = children.map(child => child.map(Number));
        if (values.slice(0, 2).some(child => child[1] !== 0) || values.slice(2).some((child, pin) => child[1] !== network[pin]![0]))
          fail("unsupported OTA child model");
        params = [values[0]![3]! + values[0]![4]!, values[1]![3]! + values[1]![4]!, ...values.slice(2).flatMap(child => child.slice(2))];
        internalElements += 18;
        if (elements.length + internalElements >= limits.maxElements) fail("circuit element limit exceeded");
      }
      if (!params.every(Number.isFinite) || network.some((_, pin) => params[4 + pin * 3]! <= 0)) fail("invalid OTA model parameters");
      builtIn = Object.freeze({ width: 1, height: 1,
        ports: Object.freeze([1, 2, 3, 4, 5].map(node => ({ label: "", node, side: 2, position: 0 }))),
        circuit: Object.freeze({ timeStep, elements: Object.freeze([
          internal("rail", "R", [0, 40, params[0]!, 0, 0, .5], [14]), internal("rail", "R", [0, 40, params[1]!, 0, 0, .5], [15]),
          ...network.map(([polarity, base, collector, emitter], pin) =>
            internal("transistor", "402", [polarity, ...params.slice(2 + pin * 3, 5 + pin * 3)], [base, collector, emitter]))
        ]) }) });
    } else if (type === "dar") {
      if (!xml) fail("Darlington requires XML");
      if (flags & ~3079) fail("unsupported Darlington flags");
      params = [number(6, 1), number(7, 0), number(8, 0), number(9, 100), number(10, 0), number(11, 0), number(12, 100)];
      if (![1, -1].includes(params[0]!) || params[3]! <= 0 || params[6]! <= 0) fail("invalid Darlington model parameters");
      builtIn = Object.freeze({ width: 1, height: 1,
        ports: Object.freeze([1, 2, 3].map(node => ({ label: "", node, side: 2, position: 0 }))),
        circuit: Object.freeze({ timeStep, elements: Object.freeze([
          internal("transistor", "dar", [params[0]!, ...params.slice(1, 4)], [1, 2, 4]),
          internal("transistor", "dar", [params[0]!, ...params.slice(4, 7)], [4, 2, 3])
        ]) }) });
    } else if (type === "IGBT") {
      if (!xml) fail("IGBT requires XML");
      if (flags & ~3079) fail("unsupported IGBT flags");
      params = [number(6, 5), number(7, 5), number(8, .5), number(9, 0), number(10, 0), number(11, 0),
        number(12, 0), number(13, 0), number(14, 0), number(15, 0), number(16, 0)];
      if (params[1]! <= 0 || params[2]! <= 0 || params.slice(3, 6).some(value => value < 0)) fail("invalid IGBT model parameters");
      builtIn = Object.freeze({ width: 1, height: 1,
        ports: Object.freeze([1, 2, 3].map(node => ({ label: "", node, side: 2, position: 0 }))),
        circuit: Object.freeze({ timeStep, elements: Object.freeze([
          internal("mosfet", "IGBT", [params[0]!, params[1]!, 0, 0, params[6]!, params[7]!, params[8]!, params[4]!, params[5]!], [1, 3, 4]),
          internal("transistor", "IGBT", [-1, params[9]!, params[10]!, params[2]!, 1e-13, 1, 1, 0, 0, 1, params[3]!], [4, 3, 2]),
          ...(flags & 2 ? [internal("diode", "IGBT", [.805904783], [3, 2])] : [])
        ]) }) });
    } else if (type === "Optocoupler") {
      if (!xml) fail("optocoupler requires XML");
      if (flags & ~7171) fail("unsupported optocoupler flags");
      params = [number(6, 1), number(7, 0), number(8, 0)];
      if (params[0]! < 0) fail("optocoupler CTR must be nonnegative");
      builtIn = Object.freeze({ width: 2, height: 2,
        ports: Object.freeze([0, 1, 2, 3].map(pin => ({ label: "", node: pin + 1, side: pin < 2 ? 2 : 3, position: pin % 2 }))),
        circuit: Object.freeze({ timeStep, elements: Object.freeze([
          internal("diode", "Optocoupler", [.805904783], [1, 6]),
          internal("photocurrent", "Optocoupler", [2, params[0]!], [6, 2, 5, 3]),
          internal("transistor", "Optocoupler", [1, params[1]!, params[2]!, 700], [5, 3, 4])
        ]) }) });
    } else if (kind === "subcircuit") {
      if (!custom) fail("subcircuit requires an XML model");
      if (flags & ~7171) fail("unsupported subcircuit flags");
      label = words[6]!;
    } else if (kind === "controlled-voltage" || kind === "controlled-current") {
      const chip = type === "212" || type === "213";
      params = [chip ? number(6, 2) : 0];
      if (chip && (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 26)) fail("controlled source input count must be 1..26");
      if (flags & ~(chip ? 1 : 0)) fail("unsupported controlled source flags");
      label = words[chip ? 7 : 6] ?? (chip ? ".1*(a-b)" : type === "cv" ? "v(in)" : ".001*v(in)");
      if (!xml) label = label.replaceAll("\\p", "+");
      expression = parseExpression(label);
    } else if (kind === "scope") {
      if (flags !== 0) fail("unsupported embedded scope flags");
      if (!xml) {
        if (!words[6] || words.length !== 7) fail("invalid embedded scope record");
        if (legacyScopes.length >= limits.maxElements) fail("circuit scope limit exceeded");
        legacyScopes.push({ words: ["o", ...words[6]!.split("_")], embeddedElement: elements.length });
      }
    } else if (kind === "adder") {
      params = [type === "HalfAdder" ? 1 : number(6, 4)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 32) fail("adder bit count must be 1..32");
      if (flags & ~7171) fail("unsupported adder layout");
      const bus = xml && type === "FullAdder" ? number(7, 0) : 0;
      if (![0, 2].includes(bus)) fail("unsupported adder bus mode");
      if (bus) params.push(bus);
    } else if (kind === "digital-comparator") {
      params = [number(6, 4), number(7, 0), number(8, 0), number(9, 0), number(10, 0)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 32) fail("digital comparator bit count must be 1..32");
      if (![0, 2].includes(params[1]!) || flags & ~7169) fail("unsupported digital comparator layout");
      if (params.slice(2).some(v => v !== 0 && v !== 5)) fail("unsupported saved digital comparator output");
    } else if (kind === "bus-input" || kind === "bus-splitter") {
      params = [number(6, 4)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 32) fail("bus width must be 1..32");
      if (kind === "bus-input") {
        params.push(Math.trunc(number(7, 0)));
        if (!Number.isSafeInteger(params[1])) fail("bus value exceeds safe integer precision");
        if (number(8, 0) !== 0) fail("unsupported bus input position");
      } else {
        params.push(number(7, 1));
        if (!Number.isInteger(params[1]) || params[1]! < 1 || params[0]! * params[1]! > 32) fail("total bus width must be 1..32");
      }
    } else if (kind === "wattmeter") {
      params = [number(6, 0), number(7, 0)];
      if (!Number.isInteger(params[0]) || Math.abs(params[0]!) > 1_000_000) fail("invalid wattmeter width");
      if (params[1] !== 0 && params[1] !== 1) fail("unsupported wattmeter measurement");
    } else if (kind === "gyrator") {
      params = [number(6, 1000), number(7, 32)];
      if (params[0]! <= 0) fail("gyrator resistance must be positive");
      if (!Number.isInteger(params[1]) || !params[1] || Math.abs(params[1]!) > 1_000_000 || coordinates[0] === coordinates[2])
        fail("gyrator requires distinct port columns and nonzero integer spacing");
      if (flags & ~3) fail("unsupported gyrator flags");
    } else if (type === "rw") {
      if (flags & ~15) fail("unsupported routed wire flags");
      const route = words[6]?.trim();
      params = route ? route.split(";").flatMap(point => {
        const pair = point.split(",");
        if (pair.length !== 2 || pair.some(value => !value.trim())) fail("invalid routed wire point");
        const values = pair.map(Number);
        if (values.some(value => !Number.isInteger(value) || Math.abs(value) > 1_000_000)) fail("invalid routed wire coordinate");
        return values;
      }) : [];
      // Missing or stale routes use the measured horizontal-then-vertical path.
      if (params.length < 4 || params[0] !== coordinates[0] || params[1] !== coordinates[1]
        || params.at(-2) !== coordinates[2] || params.at(-1) !== coordinates[3])
        params = [coordinates[0]!, coordinates[1]!, coordinates[2]!, coordinates[1]!, coordinates[2]!, coordinates[3]!];
    } else if (kind === "memristor") {
      params = [number(6, 100), number(7, 16000), number(8, 0), number(9, 1e-8), number(10, 1e-10)];
      if (params[0]! <= 0 || params[1]! <= 0) fail("memristor resistance must be positive");
      if (params[3]! <= 0 || params[2]! < 0 || params[2]! > params[3]!) fail("invalid memristor doped or total width");
      if (params[4]! < 0) fail("memristor mobility must be nonnegative");
      if (flags) fail("unsupported memristor flags");
    } else if (kind === "three-phase-motor") {
      if (flags & ~7) fail("unsupported three-phase motor flags");
      params = [.435, .816, .0294, .0297, .0287, .05, 1].map((fallback, index) => number(6 + index, fallback));
      if (params[0]! < 0 || params[1]! < 0 || params[2]! <= 0 || params[3]! <= 0 || params[4]! < 0
        || params[4]! ** 2 >= params[2]! * params[3]! || params[5]! < 0 || params[6]! <= 0)
        fail("invalid three-phase motor parameters");
    } else if (kind === "dc-motor") {
      if (!xml) fail("DC motor requires XML");
      if (flags & ~1031) fail("unsupported DC motor flags");
      params = [.5, 1, .15, .15, .02, .05, 1, 0].map((fallback, index) => number(6 + index, fallback));
      if (params[0]! <= 0 || params[1]! <= 0 || params[4]! <= 0 || params[5]! < 0 || params[6]! <= 0)
        fail("invalid DC motor parameters");
    } else if (kind === "relay-coil" || kind === "relay-contact") {
      label = decode(words[6] ?? "label");
      if (kind === "relay-coil") {
        params = [number(7, .2), number(8, 0), number(9, .02), number(10, 20), number(11, .015), number(12, .005), number(13, 0), number(14, 0), number(15, 0)];
        if (params[0]! <= 0 || params[3]! <= 0 || params[2]! <= params[4]! || params[4]! < 0 || params[5]! < 0) fail("invalid relay coil parameters");
        if (![0, 1, 2, 3].includes(params[6]!) || ![0, 1, 2, 3].includes(params[7]!) || ![0, 1].includes(params[8]!) || flags) fail("unsupported relay coil type, state or flags");
      } else {
        params = [number(7, .05), number(8, 1e6), number(9, 0)];
        if (params[0]! <= 0 || params[1]! <= 0 || ![0, 1].includes(params[2]!) || flags & ~7) fail("invalid relay contact parameters");
      }
    } else if (kind === "relay") {
      params = [number(6, 1), number(7, .2), number(8, 0), number(9, .05), number(10, 1e6),
        number(11, .02), number(12, 20), number(13, .015), number(14, .005), number(15, 0)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 16) fail("relay pole count must be 1..16");
      if (params[1]! <= 0) fail("relay inductance must be positive");
      if ([params[3]!, params[4]!, params[6]!].some(v => v <= 0)) fail("relay resistance must be positive");
      if (params[7]! < 0 || params[5]! <= params[7]!) fail("invalid relay pickup/dropout threshold");
      if (params[8]! <= 0) fail("relay switching time must be positive");
      if (![0, 1, 2].includes(params[9]!)) fail("invalid relay saved position");
      if (flags & ~22) fail("unsupported relay flags");
    } else if (kind === "transmission-line") {
      params = [number(6, 1), number(7, 75), number(8, 0)];
      if (params[0]! <= 0) fail("transmission line delay must be positive");
      if (params[1]! <= 0) fail("transmission line impedance must be positive");
      if (flags) fail("unsupported transmission line flags");
      if (coordinates[0] !== coordinates[2] && coordinates[1] !== coordinates[3]) fail("transmission line must be horizontal or vertical");
    } else if (kind === "tapped-transformer") {
      params = [number(6, 4), number(7, 1), number(8, 0), number(9, 0), number(10, 0), number(11, .99)];
      if (params[0]! <= 0) fail("transformer inductance must be positive");
      if (params[1]! <= 0) fail("transformer ratio must be positive");
      if (params[5]! < 0 || params[5]! >= 1) fail("transformer coupling must be between zero and one, excluding one");
      if (flags & ~3) fail("unsupported tapped transformer flags");
    } else if (kind === "transformer") {
      params = [number(6, 4), number(7, 1), number(8, 0), number(9, 0), number(10, .999),
        xml ? number(12, coordinates[3]! - coordinates[1]! || 32) : coordinates[3]! - coordinates[1]! || 32, number(11, 0)];
      if (params[0]! <= 0) fail("transformer inductance must be positive");
      if (params[1]! <= 0) fail("transformer ratio must be positive");
      if (params[4]! < 0 || params[4]! >= 1) fail("transformer coupling must be between zero and one, excluding one");
      if (!params[5]) fail("transformer winding span must be nonzero");
      if (flags & ~7) fail("unsupported transformer flags");
    } else if (kind === "phase-comparator") {
      if (flags & ~3073) fail("unsupported phase comparator flags");
    } else if (kind === "vco") {
      if (flags & ~3073) fail("unsupported VCO flags");
    } else if (kind === "current-conveyor") {
      params = [number(6, 1)];
      if (flags & ~3073) fail("unsupported current conveyor flags");
    } else if (kind === "potentiometer") {
      const resistance = number(6), saved = number(7);
      if (resistance <= 0) fail("potentiometer resistance must be positive");
      if (flags & ~1) fail("unsupported potentiometer flags");
      let position = Math.round((saved - .005) * 100 / .99);
      if (xml) position = Math.max(0, Math.min(100, position));
      params = [resistance, .005 + .99 * position / 100];
      if (!Number.isFinite(params[1])) fail("potentiometer numerical overflow");
    } else if (type === "ThermistorNTC") {
      const r25 = number(6), r50 = number(7), min = number(8), max = number(9);
      const position = Math.max(0, Math.min(100, Math.trunc(number(10) * 100)));
      const temperature = Math.round(min + (max - min) * (.005 + .99 * position / 100));
      if (r25 <= 0 || r50 <= 0 || temperature <= -273.15) fail("invalid thermistor resistance or temperature");
      const beta = Math.log(r25 / r50) / (1 / 298.15 - 1 / 323.15);
      const resistance = Math.round(r25 * Math.exp(beta * (1 / (temperature + 273.15) - 1 / 298.15)));
      if (!Number.isFinite(resistance) || resistance <= 0) fail("thermistor resistance is not representable");
      params = [resistance, temperature];
    } else if (kind === "resistor" || kind === "capacitor" || kind === "inductor") {
      params = [number(6), number(7, 0)];
      if (params[0]! <= 0) fail(`expected positive ${kind === "resistor" ? "resistance" : kind === "capacitor" ? "capacitance" : "inductance"}`);
      if (kind === "resistor") params.pop();
      if (kind === "inductor") params.push(number(8, 0), number(9, 0));
      if (kind === "capacitor") {
        const series = xml || flags & 4 ? number(9, 0) : 0;
        if (series < 0) fail("capacitor series resistance must be nonnegative");
        params.push(series, number(8, .001));
        if (type === "pc") {
          const reverse = number(10, 1);
          if (reverse < 0) fail("capacitor reverse voltage limit must be nonnegative");
          params.push(reverse);
        }
      }
    } else if (kind === "crystal") {
      params = [number(6), number(7), number(8), number(9), number(10, 0), number(11, 0), number(12, 0)];
      if (params.slice(0, 4).some(value => value <= 0)) fail("crystal capacitances, inductance and resistance must be positive");
    } else if (kind === "am-source" || kind === "fm-source") {
      params = [number(6, kind === "fm-source" ? 800 : 1000), number(7, 40), number(8, 5)];
      if (kind === "fm-source") params.push(number(9, 200));
      if (params[0]! < 0 || params[1]! < 0) fail("modulation frequencies must be nonnegative");
    } else if (kind === "sweep") {
      params = [number(6), number(7), number(8, 5), number(9, 0.1)];
      if (params[0]! <= 0 || params[1]! <= params[0]! || params[3]! <= 0) fail("invalid sweep frequency range or duration");
    } else if (type === "172") {
      const waveform = number(6), saved = number(7), max = number(8), min = number(9, 0);
      if (waveform !== 6 && waveform !== 7) fail("unsupported variable voltage waveform");
      if (max <= min) fail("variable voltage maximum must exceed minimum");
      // The imported control selects one of 100 positions. Legacy constructors
      // retain out-of-range positions; XML imports use the clamping setter.
      let position = Math.trunc((saved - min) * 100 / (max - min));
      if (xml) position = Math.max(0, Math.min(100, position));
      const voltage = min + (max - min) * position / 100;
      if (!Number.isFinite(voltage)) fail("variable voltage numerical overflow");
      params = [0, 0, voltage, 0, 0, 0.5];
    } else if (kind === "voltage" || kind === "rail") {
      params = [type === "n" ? 6 : number(6, type === "A" ? 1 : 0), number(7, 40), number(8, 5), number(9, 0), !xml && flags & 2 ? Math.PI / 2 : number(10, 0), number(11, 0.5)];
      if (!Number.isInteger(params[0]) || params[0]! < 0 || params[0]! > 6) fail("unsupported voltage waveform");
      if (params[1]! < 0 || params[5]! < 0 || params[5]! > 1) fail("invalid waveform frequency or duty cycle");
    } else if (kind === "diac") {
      params = [number(6, 500), number(7, 1e8), number(8, 30), number(9, .01)];
      if (params[0]! <= 0 || params[1]! <= 0 || params[2]! < 0 || params[3]! < 0) fail("invalid DIAC resistance or threshold");
    } else if (kind === "spark-gap") {
      params = [number(6), number(7), number(8), number(9)];
      if (params[0]! <= 0 || params[1]! <= 0 || params[2]! < 0 || params[3]! < 0) fail("invalid spark gap resistance or threshold");
    } else if (kind === "ammeter") {
      params = [number(6, 0)];
      if (params[0] !== 0) fail("unsupported ammeter measurement");
      label = xml ? words[7] ?? "" : words.slice(8).join(" ");
    } else if (kind === "transistor") {
      params = [number(6), number(7, 0), number(8, 0), number(9, 100)];
      if (params[0] !== 1 && params[0] !== -1) fail("transistor polarity must be 1 or -1");
      if (params[3]! <= 0) fail("transistor beta must be positive");
      const name = words[10] ?? "default", model = transistorModels.get(name);
      if (!model && name !== "default") fail(`unsupported transistor model '${name}'`);
      if (model) params.push(...model);
    } else if (kind === "mosfet" || kind === "jfet") {
      params = [number(6, kind === "jfet" ? -4 : 1.5), number(7, kind === "jfet" ? .00125 : 0.02)];
      if (xml && words[8] !== undefined) params.push(number(8), number(9));
      if (xml && words[10] !== undefined) params.push(number(10), number(11), number(12));
      if (xml && words[13] !== undefined) params.push(number(13), number(14));
      if (params[1]! <= 0) fail("FET beta must be positive");
    } else if (kind === "battery") {
      if (!xml) fail("Battery requires XML parameters and a charge-voltage curve");
      params = words.slice(6).map((_, index) => number(index + 6));
      if (params.length < 11 || params.length % 2 !== 1 || params[0]! < 0 || params.slice(1, 4).some(value => value <= 0)) fail("invalid battery parameters");
      if (params[7] !== 0 || params.at(-2) !== 1) fail("battery curve must span 0 to 100 percent");
      for (let index = 9; index < params.length; index += 2)
        if (params[index]! <= params[index - 2]!) fail("battery charge points must increase");
    } else if (kind === "fuse") {
      params = [number(6, .0613), number(7, 6.73), number(8, 0), words[9] === "true" ? 1 : 0];
      if (params[0]! <= 0 || params[1]! < 0 || words[9] !== undefined && !["true", "false"].includes(words[9])) fail("invalid fuse parameters");
    } else if (kind === "lamp") {
      params = [number(6, 300), number(7, 100), number(8, 120), number(9, .4), number(10, .4)];
      if (params.some(value => value <= 0)) fail("lamp parameters must be positive");
    } else if (kind === "triac") {
      params = [number(6, .01), number(7, .0082), number(8, 100), words[9] === "true" ? 1 : 0];
      if (params.slice(0, 3).some(value => value <= 0) || words[9] !== undefined && !["true", "false"].includes(words[9])) fail("invalid TRIAC coefficients or state");
      if (flags & 2) fail("unsupported smoothed TRIAC model");
    } else if (kind === "scr") {
      params = [number(8, .01), number(9, .0082), number(10, 50)];
      if (params.some(value => value <= 0)) fail("SCR coefficients must be positive");
      if (flags & 2) fail("unsupported smoothed SCR model");
    } else if (kind === "triode") {
      params = [number(6, 93), number(7, 680)];
      if (params.some(value => value <= 0)) fail("triode coefficients must be positive");
    } else if (type === "175") params = [];
    else if (kind === "diode") {
      const schottky = type === "d" && words[6] === "BAT85" && (xml || !!(flags & 2));
      params = [schottky ? .026459895 * Math.log1p(1 / 2.076e-7)
        : (words[6] === "default" || type === "z" && words[6] === "default-zener") ? 0.805904783 : number(6, 0.805904783)];
      // Measured BAT85 I/V: Is=207.6 nA, n=1.023 at 300 K, Rs=2.326 ohm.
      if (schottky) params.push(0, 0, 0, .026459895, 2.076e-7, 2.326);
      if (params[0]! <= 0) fail("expected positive diode forward voltage");
      if (type === "176") {
        params.push(number(7, 0), number(8, 4e-12));
        if (params[2]! <= 0) fail("varactor capacitance must be positive");
      }
      if (type === "z") {
        params.push(number(7, 5.6));
        if (params[1]! <= 0) fail("expected positive Zener breakdown voltage");
        if (xml) params.push(0, 0, number(8), number(9), number(10));
      }
    } else if (kind === "led") {
      if (flags & 2 && !["old-default-led", "default-led"].includes(words[6]!)) fail(`unsupported LED model '${words[6]}'`);
      const color = flags & 3 ? 7 : 6;
      const forward = flags & 2 || !(flags & 1) ? 2.1024259 : number(6);
      if (forward <= 0) fail("expected positive LED forward voltage");
      params = [forward, number(color, 1), number(color + 1, 0), number(color + 2, 0)];
      if (params.slice(1).some(c => c < 0 || c > 1)) fail("LED color channels must be between 0 and 1");
      if (flags & 2 && words[6] === "default-led") params.push(3.73 * .025865, 9.32e-11, .042);
    } else if (kind === "comparator") params = [15, -15, 100000, number(6, 0)];
    else if (kind === "norton") {
      if (flags & ~3) fail("unsupported Norton layout");
      params = [12, 0, 100000, number(6, 0)];
    } else if (kind === "opamp") {
      params = [number(6, 15), number(7, -15), xml ? number(8, 100000) : flags & 4 ? 1000 : 100000,
        xml ? number(9, 0) : number(10, 0) - number(9, 0)];
      if (!Number.isFinite(params[3])) fail("op-amp saved input numerical overflow");
      if (params[2]! <= 0) fail("expected positive op-amp gain");
      if (params[0]! <= params[1]!) fail("invalid op-amp voltage rails");
    } else if (kind === "logic-input") {
      params = [words[6] === "true" ? 0 : words[6] === "false" ? 1 : number(6, 0), number(8, 5), number(9, 0)];
      if (!Number.isInteger(params[0]) || params[0]! < 0 || params[0]! > (flags & 1 ? 2 : 1)) fail("invalid logic input position");
    } else if (kind === "logic-output") params = [number(6, 2.5)];
    else if (kind === "rom" || kind === "sram") {
      params = [number(6, 4), number(7, 4)];
      if (params.some(bits => !Number.isInteger(bits) || bits < 1 || bits > 32)) fail(`${type} bit counts must be 1..32`);
      params.push(number(9, 0));
      if (![0, 2].includes(params[2]!)) fail(`unsupported ${type} bus mode`);
      if (flags & ~(kind === "sram" ? 7177 : params[2] === 2 ? 7173 : 3077)) fail(`unsupported ${type} flags`);
      const memory = new Map<number, number>(), maximumAddress = 0x7fffffff, hex = kind === "rom" && Boolean(flags & 4);
      for (const line of (words[8] ?? "").split("\n")) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        let address = Number((hex ? "0x" : "") + line.slice(0, colon).trim());
        if (!line.slice(0, colon).trim() || !Number.isInteger(address) || address < -0x80000000 || address > maximumAddress) fail(`invalid ${type} address`);
        for (const word of tokens(line.slice(colon + 1))) {
          const value = Number((hex ? "0x" : "") + word);
          if (!Number.isInteger(value) || value < -0x80000000 || value > 0xffffffff || address > maximumAddress) fail(`invalid ${type} word or address`);
          memory.set(address++, value >>> 0);
        }
      }
      for (const [address, value] of memory) params.push(address, value);
    }
    else if (kind === "adc" || kind === "dac") {
      params = [number(6, 4)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 31) fail("converter bit count must be 1..31");
      if (flags & ~3073) fail("unsupported converter flags");
    } else if (kind === "multiplexer" || kind === "demultiplexer") {
      params = [number(6, 2), number(7, 0), number(8, 4), number(9, 0)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 8) fail("multiplexer select bit count must be 1..8");
      const bus = kind === "multiplexer" && params[1] === 2;
      if (!Number.isInteger(params[2]) || params[2]! < 1 || params[2]! > 32) fail("multiplexer data width must be 1..32");
      if ((!bus && (params[1] !== 0 || params[2] !== 4 || params[3] !== 0)) || ![0, 2].includes(params[3]!)
        || flags & ~(bus ? 7169 : kind === "demultiplexer" ? 3089 : 3073)) fail("unsupported multiplexer mode");
    } else if (kind === "led-matrix") {
      const columns = number(6, 8), rows = number(7, 8);
      if (![columns, rows].every(n => Number.isSafeInteger(n) && n >= 1)) fail("invalid LED matrix dimensions");
      if (columns + rows > limits.maxNodes) fail("LED matrix pin limit exceeded");
      if (columns * rows > limits.maxDelaySamples) fail("LED matrix junction limit exceeded");
      if (flags & ~7171 || words.length > 8) fail("unsupported LED matrix flags or fields");
      params = [columns, rows];
    } else if (kind === "segment-display") {
      params = [number(6, 7), number(7, 0), number(8, 0)];
      if (params[0] !== 7 || ![0, 1].includes(params[1]!) || ![0, 1].includes(params[2]!)) fail("unsupported segment display mode");
      if (flags & ~7169) fail("unsupported segment display flags");
    } else if (kind === "segment-decoder") {
      params = [number(6, 4), number(7, 0)];
      if (params[0] !== 4 || params[1] !== 0) fail("unsupported segment decoder mode");
      if (flags & ~3073) fail("unsupported segment decoder flags");
    } else if (kind === "instruction-display") {
      params = [number(6, 4), number(7, 14)]; label = words[8] ?? "";
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 32) fail("instruction display width must be 1..32");
      if (flags !== 0 || params[1]! <= 0 || params[1]! > 128) fail("unsupported instruction display flags or font size");
      if (label.length > 4096) fail("instruction display table length limit exceeded");
    } else if (kind === "decimal-display") {
      params = [number(6, 4), number(7, 0)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 32) fail("display bit count must be 1..32");
      if (![0, 1, 2].includes(params[1]!)) fail("unsupported display mode");
      if (flags & ~7175) fail("unsupported display flags");
      const bus = xml ? number(8, 0) : 0;
      if (![0, 2].includes(bus)) fail("unsupported display bus mode");
      if (bus) params.push(bus);
    }
    else if (["and", "nand", "or", "nor", "xor", "xnor"].includes(kind!)) {
      params = [number(6, 2), number(7, 0), number(8, 5)];
      if (!Number.isInteger(params[0]) || params[0]! < 1 || params[0]! > 16) fail("logic gate input count must be 1..16");
      if (params[2]! <= 0) fail("gate high voltage must be positive");
      const delay = xml ? number(9, 0) : 0;
      if (delay < 0) fail("gate propagation delay must be nonnegative");
      if (delay) params.push(delay);
    } else if (kind === "inverter") params = [number(6, 0.5), number(7, 5)];
    else if (kind === "schmitt") {
      params = [number(6, .5), number(7, 1.66), number(8, 3.33), number(9, 5), number(10, 0)];
      if (params[0]! < 0 || params[1]! >= params[2]! || params[3]! <= params[4]!) fail("invalid Schmitt slew rate, thresholds or output rails");
    }
    else if (kind === "sequence-generator") {
      if (!xml) fail("sequence generator requires XML format");
      const count = number(6, 8), high = number(8, 5), data = tokens(words[7] ?? "0");
      if (!Number.isSafeInteger(count) || count < 1) fail("invalid sequence generator bit count");
      if (count > limits.maxDelaySamples) fail("sequence generator stored-sample limit exceeded");
      if (flags & ~7175) fail("unsupported sequence generator flags");
      if (high <= 0) fail("sequence generator high voltage must be positive");
      if (data.length !== Math.ceil(count / 32)) fail("invalid sequence generator data word count");
      const pattern = data.map(value => Number(value));
      if (pattern.some(value => !Number.isInteger(value) || value < -2147483648 || value > 4294967295)) fail("invalid sequence generator data word");
      params = [count, high, ...pattern];
    }
    else if (kind === "shift-register") {
      const count = number(6, 8), word = number(7, 0);
      if (!Number.isInteger(count) || count < 1 || count > 32) fail("shift-register bit count must be 1..32");
      if (flags & ~(type === "PisoShift" ? 7175 : 7169)) fail("unsupported shift-register flags");
      if (!Number.isInteger(word) || word < -2147483648 || word > 4294967295) fail("invalid shift-register saved word");
      params = [count, ((word % 2 ** count) + 2 ** count) % 2 ** count, number(8, 0)];
    }
    else if (kind === "latch") {
      const count = number(6, 4);
      if (!Number.isInteger(count) || count < 1 || count > 32) fail("latch bit count must be 1..32");
      const bus = xml ? number(7 + count, 0) : 0;
      if (![0, 2].includes(bus)) fail("unsupported latch bus mode");
      if (flags & ~(bus === 2 ? 7183 : 3087)) fail("unsupported latch flags");
      params = [count, ...Array.from({ length: count }, (_, bit) => xml || flags & 2 ? number(7 + bit, 0) : 0)];
      if (bus) params.push(bus);
    }
    else if (kind === "loadable-counter") {
      const count = number(6, 4), modulus = number(7, 0), bus = number(8, 0);
      if (!xml) fail("loadable counter requires XML format");
      if (!Number.isInteger(count) || count < 1 || count > 32) fail("loadable counter bit count must be 1..32");
      if (!Number.isInteger(modulus) || modulus < 0 || modulus > 2 ** count) fail("invalid loadable counter modulus");
      if (![0, 2].includes(bus)) fail("unsupported loadable counter bus mode");
      if (flags & ~7169) fail("unsupported loadable counter flags");
      params = [count, modulus, bus, ...Array.from({ length: count }, (_, bit) => number(9 + bit, 0))];
    }
    else if (kind === "binary-counter") {
      const count = number(6, 4), inverted = words[7 + count] ?? "true";
      if (!Number.isInteger(count) || count < 1 || count > 32) fail("counter bit count must be 1..32");
      if (!["true", "false"].includes(inverted)) fail("invalid counter reset polarity");
      const modulus = number(8 + count, 0);
      if (!Number.isInteger(modulus) || modulus < 0 || modulus > 2 ** count) fail("invalid counter modulus");
      const bus = xml ? number(9 + count, 0) : 0;
      if (![0, 2].includes(bus)) fail("unsupported counter bus mode");
      if (flags & ~(bus === 2 ? 7183 : 3087)) fail("unsupported counter flags");
      params = [count, inverted === "true" ? 1 : 0, modulus, ...Array.from({ length: count }, (_, bit) => number(7 + bit, 0))];
      if (bus) params.push(bus);
    }
    else if (kind === "flip-flop") {
      const saved = number(6, 0);
      params = [saved, xml ? number(7) : saved > 2.5 ? 0 : 5];
      if (flags & ~3087) fail("unsupported flip-flop flags");
    }
    else if (kind === "timer") params = [number(6, 0)];
    else if (kind === "decade") {
      const count = number(6, 10);
      if (!Number.isInteger(count) || count < 2 || count > 16) fail("decade output count must be 2..16");
      params = [count, ...Array.from({ length: count }, (_, i) => number(7 + i, i === 0 ? 5 : 0))];
    } else if (kind === "current") params = [number(6, 0.01)];
    else if (kind === "analog-switch") {
      params = [number(6, 20), number(7, 1e10), number(8, 2.5)];
      if (params[0]! <= 0 || params[1]! <= 0) fail("analog switch resistances must be positive");
      if (flags & ~5) fail("unsupported analog switch flags");
    } else if (kind === "switch") {
      const legacySuffix = !xml && (words[9] === "true" || words[9] === "false");
      const count = type === "S" ? legacySuffix ? 2 : number(9, 2) : 1;
      const position = words[6] === "true" ? 1 : words[6] === "false" ? 0 : number(6);
      if (!Number.isInteger(count) || count < 1 || count > 16) fail("switch throw count must be 1..16");
      if (!Number.isInteger(position) || position < 0 || position >= count + (type === "s" || flags & 1 ? 1 : 0)) fail("invalid switch position");
      params = type === "S" ? [position, count] : [position];
    } else if (type === "p" && xml) {
      params = [number(6, 0)];
      if (params[0]! < 0) fail("probe resistance must be nonnegative");
      label = words[7] ?? "";
    } else if (kind === "audio-output") {
      params = [number(6, 1), number(7, 8000), number(8, 1)];
      if (params[0]! <= 0 || !Number.isInteger(params[1]) || params[1]! <= 0
        || !Number.isSafeInteger(params[2]) || params[2]! < 1) fail("invalid audio output capture metadata");
    } else if (kind === "text" || kind === "label") {
      params = kind === "text" ? [number(6, 16)] : [];
      const text = words.slice(kind === "text" ? 7 : 6).join(" ");
      const encoded = !xml && !(flags & 4) ? text.replaceAll("+", " ").replaceAll("%2b", "+").replaceAll("%2B", "+") : text;
      for (let i = 0; i < encoded.length; i++) {
        const character = encoded[i]!;
        if (!xml && flags & 4 && character === "\\" && i + 1 < encoded.length) {
          const escaped = encoded[++i]!;
          label += escaped === "s" ? " " : escaped === "n" ? "\n" : escaped === "r" ? "\r" : escaped === "p" ? "+" : escaped === "q" ? "=" : escaped;
        } else label += character;
      }
      for (const character of label) {
        const code = character.codePointAt(0)!;
        if ((code < 32 && ![9, 10, 13].includes(code)) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff)
          fail("text contains a character invalid in XML");
      }
    }
    if (xml && (kind === "voltage" || kind === "rail")) {
      const resistance = number(12, 0);
      if (resistance < 0) fail("source internal resistance must be nonnegative");
      params.push(resistance);
    }
    const maxBrightnessCurrent = kind === "led" ? number(flags & 3 ? 10 : 9, .01) : undefined;
    elements.push(Object.freeze({ kind: kind!, type, start: [coordinates[0]!, coordinates[1]!] as const,
      end: [coordinates[2]!, coordinates[3]!] as const, flags, params: Object.freeze(params),
      ...(expression === undefined ? {} : { expression }),
      ...(customLogic === undefined ? {} : { customLogic }),
      ...(parsed.nodes.has(elements.length) ? { localNodes: Object.freeze(parsed.nodes.get(elements.length)!) } : {}),
      ...(builtIn ? { subcircuit: builtIn } : {}),
      ...(custom ? { subcircuit: Object.freeze({ width: custom.width, height: custom.height, ports: Object.freeze(custom.ports), circuit: parseRecords(custom.content, limits, true) }) } : {}),
      ...(maxBrightnessCurrent === undefined ? {} : { maxBrightnessCurrent }), label, line: index + 1 }));
  }
  if (!elements.length && !hasHeader) throw new Error("circuit contains no elements");
  const elementTypes = elements.map(e => e.type);
  scopes.push(...legacyScopes.map(({ words, embeddedElement }, i) => readLegacyScope(words, i, elementTypes, displayFlags, embeddedElement)));
  for (const scope of scopes) if (scope.element >= elements.length || scope.plots.some(p => p.element >= elements.length))
    throw new Error("scope references an unavailable circuit element");
  return Object.freeze({ elements: Object.freeze(elements), timeStep, flags: displayFlags,
    ...(displayFlags & 64 ? { minimumTimeStep } : {}),
    ...(scopes.length ? { scopes: Object.freeze(scopes) } : {}) });
}
