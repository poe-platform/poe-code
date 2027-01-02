import { batteryVoltage } from "./battery.js";
import { evaluateExpression, type ExpressionValue, type CircuitExpression } from "./expression.js";
import { circuitLimits, type Circuit, type CircuitElement, type CircuitLimits, type CircuitState, type ElementState, type Point } from "./types.js";
import { ScopeHistory } from "./scope-history.js";
import { elementPins } from "./geometry.js";

const tappedWindings = [[0, 1], [2, 3], [3, 4]] as const;

function waveform(params: readonly number[], time: number): number {
  const [kind = 0, frequency = 40, amplitude = 5, offset = 0, phase = 0, duty = 0.5] = params;
  const angle = 2 * Math.PI * time * frequency + phase;
  let wrapped = angle % (2 * Math.PI);
  if (wrapped < 0) wrapped += 2 * Math.PI;
  const position = wrapped / (2 * Math.PI);
  let value = 1;
  if (kind === 1) value = Math.sin(angle);
  if (kind === 2) value = wrapped <= 2 * Math.PI * duty ? 1 : -1;
  if (kind === 3) value = 1 - 4 * Math.abs(position - 0.5);
  if (kind === 4) value = 2 * position - 1;
  if (kind === 5) value = wrapped < 1 ? 1 : 0;
  return offset + amplitude * value;
}

/** Legacy junctions use ideality 2 at 300 K and a saved one-ampere voltage.
 * Modern LEDs also have an internal series resistor in their measured I/V curve. */
function junction(voltage: number, element: CircuitElement, resistance = element.params[6] ?? 0): { current: number; conductance: number } {
  if (element.type === "175") {
    // Measured tunnel peak: 4.7 mA at 0.1 V. The excess and forward
    // branches give a valley followed by ordinary forward conduction.
    const forward = .0047 * Math.exp((voltage - .525) / .026);
    const tunnel = .047 * Math.exp(1 - voltage / .1);
    const excess = .00037 * Math.exp(voltage - .37);
    return {
      current: .0047 * Math.exp(-.525 / .026) * Math.expm1(voltage / .026)
        + tunnel * voltage + .00037 * Math.exp(-.37) * Math.expm1(voltage),
      conductance: forward / .026 + tunnel * (1 - voltage / .1) + excess
    };
  }
  const thermal = (element.kind === "segment-display" || element.kind === "led-matrix") ? 3.73 * .025865 : element.params[4] ?? 2 * 0.025865;
  const saturation = (element.kind === "segment-display" || element.kind === "led-matrix") ? 9.32e-11 : element.params[5] ?? 1 / Math.expm1(element.params[0]! / thermal);
  if (element.type === "z") {
    // Live I/V measurements place the reverse knee at 5 mA, with a
    // single thermal-voltage slope independent of forward ideality.
    let internal = voltage;
    if (resistance) internal = voltage < -element.params[1]!
      ? Math.max(voltage, -element.params[1]! - .025865 * Math.log1p((-voltage - element.params[1]!) / (resistance * .005)))
      : Math.min(voltage, thermal * Math.log1p(Math.max(0, voltage) / (resistance * saturation)));
    for (let iteration = 0; ; iteration++) {
      const forward = Math.exp(Math.min(80, internal / thermal));
      const reverse = (.005 - saturation) * Math.exp(Math.min(80, (-internal - element.params[1]!) / .025865));
      const current = saturation * (forward - 1) - reverse;
      const conductance = saturation * forward / thermal + reverse / .025865;
      const correction = (internal + resistance * current - voltage) / (1 + resistance * conductance);
      if (!resistance || Math.abs(correction) < 1e-12 || iteration === 20)
        return { current, conductance: conductance / (1 + resistance * conductance) };
      internal -= correction;
    }
  }
  let internal = voltage;
  if (resistance) {
    // Start above the unique solution of V = Vjunction + R * I(Vjunction).
    // Newton then decreases monotonically, without large forward exponentials.
    internal = Math.min(voltage, thermal * Math.log1p(Math.max(0, voltage) / (resistance * saturation)));
    for (let iteration = 0; iteration < 20; iteration++) {
      const exponential = Math.exp(Math.min(80, internal / thermal));
      const correction = (internal + resistance * saturation * (exponential - 1) - voltage)
        / (1 + resistance * saturation * exponential / thermal);
      internal -= correction;
      if (Math.abs(correction) < 1e-12) break;
    }
  }
  const exponential = Math.exp(Math.min(80, internal / thermal));
  const conductance = saturation * exponential / thermal;
  return { current: saturation * (exponential - 1),
    conductance: conductance / (1 + resistance * conductance) };
}

/** Filament curve measured against saved-temperature controls. */
function lampResistance(temperature: number, params: readonly number[]): number {
  const t = Math.min(5390, temperature);
  return params[2]! ** 2 / params[1]! * (1.26104 - 4.90662 * Math.sqrt(17.1839 / t - .00318794) - 7.8569 / (t - 187.56));
}

/** Measured space-charge curve and grid conduction, in plate/grid/cathode order. */
function triode(voltages: readonly number[], params: readonly number[]): { currents: number[]; conductances: number[][] } {
  const plate = voltages[0]! - voltages[2]!, grid = voltages[1]! - voltages[2]!;
  const drive = grid + plate / params[0]!;
  const gm = drive > 0 ? 1.5 * Math.sqrt(drive) / params[1]! : 0;
  const gp = drive > 0 ? gm / params[0]! : 1e-8, gg = grid > .01 ? 1 / 6000 : 0;
  const ip = drive > 0 ? drive ** 1.5 / params[1]! : plate * gp, ig = grid * gg;
  return { currents: [ip, ig, -ip - ig], conductances: [[gp, gm, -gp - gm], [0, gg, -gg], [-gp, -gm - gg, gp + gm + gg]] };
}

/** Ebers–Moll transport with Early effect: default Is=100 fA, reverse beta=1, at 300 K.
 * The B/C/E Jacobian and terminal currents share the same two junctions. */
function bipolar(voltages: readonly number[], params: readonly number[]): { currents: number[]; conductances: number[][] } {
  const [polarity = 1, , , beta = 100, saturation = 1e-13, nf = 1, nr = 1, vaf = 0, reverseEarly = 0, reverseBeta = 1] = params;
  const be = polarity * (voltages[0]! - voltages[2]!), bc = polarity * (voltages[0]! - voltages[1]!);
  // Public bias controls switch to reverse saturation at -5 thermal volts.
  // That branch uses a secant tangent, rather than the exponential derivative.
  const beReverse = be <= -5 * .025865 * nf, bcReverse = bc <= -5 * .025865 * nr;
  const forwardExp = beReverse ? 0 : Math.exp(Math.min(80, be / (0.025865 * nf))), reverseExp = bcReverse ? 0 : Math.exp(Math.min(80, bc / (0.025865 * nr)));
  const forward = saturation * (forwardExp - 1) + 1e-12 * be, reverse = saturation * (reverseExp - 1) + 1e-12 * bc;
  const gf = (beReverse ? -saturation / be : saturation * forwardExp / (0.025865 * nf)) + 1e-12;
  const gr = (bcReverse ? -saturation / bc : saturation * reverseExp / (0.025865 * nr)) + 1e-12;
  const charge = 1 - vaf * bc - reverseEarly * be;
  const base = polarity * (forward / beta + reverse / reverseBeta), collector = polarity * (forward * charge - (charge + 1 / reverseBeta) * reverse);
  const cf = gf * charge - (forward - reverse) * reverseEarly, cr = -gr * (charge + 1 / reverseBeta) - (forward - reverse) * vaf;
  const conductances = [[gf / beta + gr / reverseBeta, -gr / reverseBeta, -gf / beta], [cf + cr, -cr, -cf]];
  conductances.push(conductances[0]!.map((g, pin) => -g - conductances[1]![pin]!));
  return { currents: [base, collector, -base - collector], conductances };
}

/** Bidirectional square-law channel. Terminal order is gate, source, drain;
 * the lower polarity-adjusted potential acts as the channel's source. */
function fieldEffect(voltages: readonly number[], element: CircuitElement): { current: number; currents: number[]; conductances: number[][] } {
  const { flags, params: [threshold = 0, beta = 0] } = element;
  const polarity = flags & 1 ? -1 : 1;
  const source = polarity * voltages[1]! <= polarity * voltages[2]! ? 1 : 2, drain = 3 - source;
  const vds = polarity * (voltages[drain]! - voltages[source]!);
  const overdrive = polarity * (voltages[0]! - voltages[source]!) - threshold;
  let current: number, gm = 0, gd = 1e-8;
  if (overdrive <= 0) current = gd * vds;
  else if (vds < overdrive) {
    current = beta * vds * (overdrive - vds / 2);
    gm = beta * vds; gd = beta * (overdrive - vds);
  } else {
    current = beta / 2 * overdrive ** 2 + gd * (vds - overdrive);
    // Public loaded-capacitance traces retain the channel transconductance
    // independently of the small drain-conductance regularization.
    gm = beta * overdrive;
  }
  const currents = voltages.map(() => 0), conductances = voltages.map(() => voltages.map(() => 0));
  currents[drain] = polarity * current; currents[source] = -polarity * current;
  conductances[drain]![0] = gm; conductances[drain]![source] = -gm - gd; conductances[drain]![drain] = gd;
  conductances[source] = conductances[drain]!.map(g => -g);
  const channelCurrent = currents[2]!;
  if (element.kind === "jfet" || flags & 32) {
    const body = element.kind === "jfet" ? 0 : voltages.length === 4 ? 3 : polarity === 1 ? 1 : 2;
    for (const pin of element.kind === "jfet" ? [1] : [1, 2]) {
      if (pin === body) continue;
      // Default body/gate junction: ideality 2, 300 K, one ampere at 0.805904783 V.
      const saturation = 1 / Math.expm1(0.805904783 / (2 * 0.025865));
      const exponential = Math.exp(Math.min(80, polarity * (voltages[body]! - voltages[pin]!) / (2 * 0.025865)));
      const diodeCurrent = polarity * saturation * (exponential - 1), g = saturation * exponential / (2 * 0.025865);
      currents[body] = currents[body]! + diodeCurrent; currents[pin] = currents[pin]! - diodeCurrent;
      conductances[body]![body] = conductances[body]![body]! + g;
      conductances[body]![pin] = conductances[body]![pin]! - g;
      conductances[pin]![body] = conductances[pin]![body]! - g;
      conductances[pin]![pin] = conductances[pin]![pin]! + g;
    }
  }
  return { current: channelCurrent, currents, conductances };
}

function closedSwitchPin(element: CircuitElement): number {
  if (element.kind !== "switch") return -1;
  return element.type === "S" ? element.params[0]! < element.params[1]! ? element.params[0]! + 1 : -1
    : element.params[0] === 0 ? 1 : -1;
}

interface ConnectorEdge { readonly index: number; readonly from: string; readonly to: string; readonly a: number; readonly b: number; }

/** Recover each ideal connector lane by KCL on a spanning forest. Circulating
 * current in an ideal wire loop is indeterminate; unused loop edges carry zero. */
function connectorForest(edges: readonly ConnectorEdge[]) {
  const branches: { vertex: string; parent: string; edge: ConnectorEdge; forward: boolean }[] = [];
  const adjacency = new Map<string, { to: string; edge: ConnectorEdge; forward: boolean }[]>();
  const connectors = new Set(edges.map(edge => edge.index));
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
    adjacency.get(edge.from)!.push({ to: edge.to, edge, forward: true });
    adjacency.get(edge.to)!.push({ to: edge.from, edge, forward: false });
  }
  const visited = new Set<string>();
  for (const start of adjacency.keys()) {
    if (visited.has(start)) continue;
    visited.add(start);
    const order = [start], tree: typeof branches = [];
    for (let i = 0; i < order.length; i++) {
      const entry = order[i]!;
      for (const next of adjacency.get(entry) ?? []) {
        if (visited.has(next.to)) continue;
        visited.add(next.to);
        order.push(next.to);
        tree.push({ vertex: next.to, parent: entry, edge: next.edge, forward: next.forward });
      }
    }
    // Keep the original leaf-to-root accumulation order within each tree.
    for (let i = tree.length - 1; i >= 0; i--) branches.push(tree[i]!);
  }
  return { connectors, branches };
}

function connectorCurrents(circuit: Circuit, elements: ElementState[], terminals: readonly (readonly string[])[], { connectors, branches }: ReturnType<typeof connectorForest>): void {
  const balances = new Map<string, number>();
  const charge = (point: string, value: number): void => {
    const total = (balances.get(point) ?? 0) + value;
    if (!Number.isFinite(total)) throw new Error("circuit numerical overflow");
    balances.set(point, total);
  };
  for (const [index, state] of elements.entries()) if (!connectors.has(index)) {
    for (const [pin, point] of terminals[index]!.entries()) charge(point, state.currents[pin] ?? 0);
    charge("ground", -state.currents.reduce((sum, value) => sum + value, 0));
  }
  for (const { vertex, parent, edge, forward } of branches) {
    const value = balances.get(vertex) ?? 0;
    const amperes = forward ? value : -value, state = elements[edge.index]!, currents = [...state.currents];
    currents[edge.a] = currents[edge.a]! + amperes;
    if (edge.b >= 0) currents[edge.b] = currents[edge.b]! - amperes;
    const kind = circuit.elements[edge.index]!.kind;
    const bus = kind === "bus-splitter" || kind === "wire" && currents.length > 2 || kind === "label" && currents.length > 1;
    elements[edge.index] = { ...state, currents, current: circuit.elements[edge.index]!.type === "IGBT" ? currents[1]! : kind === "bus-splitter" || kind === "subcircuit" ? 0
      : bus ? currents.slice(0, kind === "wire" ? currents.length / 2 : currents.length).reduce((sum, value) => sum + value, 0) : currents[0]! };
    charge(parent, value);
  }
}

export class CircuitSimulation {
  readonly circuit: Circuit;
  private readonly solverCircuit: Circuit;
  readonly limits: CircuitLimits;
  private readonly expressionReferences = new Map<string, number>();
  private readonly expressionOutputs = new Map<number, number>();
  private expressionGuesses = new Map<number, ReadonlyMap<string, number>>();
  private readonly nodes: readonly (readonly number[])[];
  private readonly terminalKeys: readonly (readonly string[])[];
  private readonly forest: ReturnType<typeof connectorForest>;
  private readonly amplifierNodes: readonly (readonly number[])[];
  private readonly diacNodes: readonly (readonly number[])[];
  private readonly thyristorNodes: readonly number[];
  private scrResistances = new Map<number, number>();
  private readonly junctionNodes: readonly (readonly number[])[];
  private initialCapacitorVoltages: readonly number[];
  private readonly resetCapacitorVoltages: readonly number[];
  private readonly sourceIndices: readonly number[];
  private readonly nodeCount: number;
  private readonly nonlinear: boolean;
  private readonly weakGroundNodes: readonly number[];
  private readonly capacitorResistance: readonly number[];
  private initialCurrents: readonly number[];
  private readonly resetCurrents: readonly number[];
  private readonly byKind = new Map<CircuitElement["kind"], number[]>();
  private matrix?: Float64Array[];
  private readonly size: number;
  private state: CircuitState;
  private readonly scopeHistory: ScopeHistory;
  private solution: Float64Array<ArrayBufferLike>;
  private readonly initialDigital: readonly number[];
  private digital: number[];
  private clockHigh: boolean[];
  private customLogic = new Map<number, { ready: boolean; previous: boolean[]; outputs: boolean[]; disabled: boolean[] }>();
  private parallelLoads = new Map<number, { high: boolean; output: number }>();
  private gateDelays = new Map<number, { target: number; deadline: number; output: number }>();
  private noiseRandom = 0x6d2b79f5;
  private amplifierRandom = 1;
  private readonly noise = new Map<number, number>();
  private memoryWords = new Map<number, Map<number, number>>();
  private readonly fmPhases = new Map<number, { cycles: number; time: number }>();
  private readonly antennaPhases = new Map<number, number>();
  private readonly sweeps = new Map<number, { phase: number; frequency: number; direction: number }>();
  private relays = new Map<number, { position: number; target: number; contact: number }>();
  private readonly relayLinks = new Map<number, number>();
  private relayCoils = new Map<number, { stage: number; position: number; filtered: number; changed: number }>();
  private threePhaseMotors = new Map<number, { d: number; q: number; speed: number }>();
  private batteries = new Map<number, { voltage: number; current: number }>();
  private tailCharges = new Map<number, { charge: number; current: number }>();
  private varactorCurrents = new Map<number, number>();
  private wattmeters = new Map<number, { sum: number; cycleSum: number; cycleSteps: number;
    minimum: number; maximum: number; threshold: number; above: boolean; crossed: boolean; average?: number }>();
  private crystals = new Map<number, { parallelCurrent: number; seriesVoltage: number; seriesCurrent: number; inductorVoltage: number }>();
  private transmissionLines = new Map<number, { delay: number; samples: { time: number; left: number; right: number }[]; head: number; incoming: number[] }>();
  private delaySamples = 0;
  private transmissionTime = 0;
  private steps = 0;
  private adaptiveTimeStep: number;
  private quickSteps = 0;
  private resetBias = false;
  private work = 0;

  constructor(circuit: Circuit, options: Partial<CircuitLimits> = {}) {
    this.circuit = circuit;
    this.adaptiveTimeStep = circuit.timeStep;
    this.limits = circuitLimits(options);
    const elements = [...circuit.elements];
    const internalNodes = new Map<CircuitElement, string[]>();
    const ports = new Map<number, string[]>();
    for (let index = 0; index < elements.length; index++) {
      const model = elements[index]!.subcircuit;
      if (!model) continue;
      const nodeKey = (node: number): string => node === 0 ? "ground" : `subcircuit:${index}:${node}`;
      ports.set(index, model.ports.map(port => nodeKey(port.node)));
      const unijunction = elements[index]!.type === "Unijunction";
      const localExpression = (value: CircuitExpression): CircuitExpression => typeof value !== "object" ? value
        : { op: value.op, args: value.op === "i" ? [`subcircuit${index}_${value.args[0]}`] : value.args.map(localExpression) };
      for (const element of model.circuit.elements) {
        if (elements.length >= this.limits.maxElements) throw new Error("circuit element limit exceeded");
        const pins = elementPins(element, circuit.flags);
        if (!element.localNodes || element.localNodes.length !== pins.length) throw new Error("subcircuit terminal/node count mismatch");
        if (element.expression && !unijunction) throw new Error("unsupported subcircuit controlled expression");
        const instance = { ...element,
          ...(unijunction && element.label ? { label: `subcircuit${index}_${element.label}` } : {}),
          ...(unijunction && element.expression ? { expression: localExpression(element.expression) } : {}) };
        internalNodes.set(instance, element.localNodes.map(nodeKey));
        elements.push(instance);
      }
    }
    circuit = { ...circuit, elements };
    this.solverCircuit = circuit;
    if (circuit.elements.length > this.limits.maxElements) throw new Error("circuit element limit exceeded");
    for (const [i, e] of circuit.elements.entries()) {
      const indices = this.byKind.get(e.kind);
      if (indices) indices.push(i);
      else this.byKind.set(e.kind, [i]);
    }
    const parent = new Map<string, string>();
    const key = (point: Point): string => point.join(",");
    const root = (value: string): string => {
      if (!parent.has(value)) parent.set(value, value);
      let current = value;
      while (parent.get(current) !== current) current = parent.get(current)!;
      let child = value;
      while (child !== current) { const next = parent.get(child)!; parent.set(child, current); child = next; }
      return current;
    };
    const union = (a: string, b: string): void => { parent.set(root(a), root(b)); };
    root("ground");
    for (const element of circuit.elements) {
      if (internalNodes.has(element)) continue;
      const selected = closedSwitchPin(element);
      if (element.kind === "wire") union(key(element.start), key(element.end));
      if (selected >= 0) union(key(element.start), key(elementPins(element, circuit.flags)[selected]!));
      if (element.kind === "label") union(key(element.start), `label:${element.label}`);
    }
    // Bus width follows ideal wires and named nets, while each bit retains a
    // separate electrical node. Ordinary components connect to bit zero.
    const widths = new Map<string, number>();
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if (e.kind === "bus-input" || e.kind === "instruction-display" || e.kind === "bus-splitter") {
      const pins = elementPins(e, circuit.flags), total = e.params[0]! * (e.kind === "bus-splitter" ? e.params[1]! : 1);
      const net = root(key(pins[0]!));
      widths.set(net, Math.max(widths.get(net) ?? 1, total));
      if (e.kind === "bus-splitter") for (const point of pins.slice(total)) {
        const output = root(key(point));
        widths.set(output, Math.max(widths.get(output) ?? 1, e.params[1]!));
      }
    }
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if ((e.kind === "digital-comparator" || e.kind === "adder") && e.params[1] === 2) {
      const pins = elementPins(e, circuit.flags);
      for (const pin of [0, e.params[0]!, ...(e.kind === "adder" ? [2 * e.params[0]!] : [])]) {
        const net = root(key(pins[pin]!)); widths.set(net, Math.max(widths.get(net) ?? 1, e.params[0]!));
      }
    }
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if (e.kind === "binary-counter" && e.params[e.params[0]! + 3] === 2) {
      const net = root(key(elementPins(e, circuit.flags)[2]!));
      widths.set(net, Math.max(widths.get(net) ?? 1, e.params[0]!));
    }
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if (e.kind === "decimal-display" && e.params[2] === 2) {
      const net = root(key(elementPins(e, circuit.flags)[0]!));
      widths.set(net, Math.max(widths.get(net) ?? 1, e.params[0]!));
    }
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if (e.kind === "latch" && e.params[e.params[0]! + 1] === 2 || e.kind === "loadable-counter" && e.params[2] === 2) {
      const pins = elementPins(e, circuit.flags);
      for (const pin of [0, e.params[0]!]) {
        const net = root(key(pins[pin]!)); widths.set(net, Math.max(widths.get(net) ?? 1, e.params[0]!));
      }
    }
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if (e.kind === "multiplexer" && e.params[1] === 2) {
      const pins = elementPins(e, circuit.flags), lanes = e.params[2]!, count = 2 ** e.params[0]!;
      for (const pin of [...Array.from({ length: count }, (_, channel) => channel * lanes), pins.length - lanes]) {
        const net = root(key(pins[pin]!)); widths.set(net, Math.max(widths.get(net) ?? 1, lanes));
      }
    }
    for (const e of circuit.elements.filter(e => !internalNodes.has(e))) if ((e.kind === "rom" || e.kind === "sram") && e.params[2] === 2) {
      const pins = elementPins(e, circuit.flags), address = e.params[0]!, data = e.params[1]!, controls = e.kind === "sram" ? 2 : 1;
      for (const [pin, width] of [[controls, address], [controls + address, data], ...(e.flags & 8 ? [[controls + address + data, data]] : [])]) {
        const net = root(key(pins[pin!]!)); widths.set(net, Math.max(widths.get(net) ?? 1, width!));
      }
    }
    const laneKey = (point: Point, bit: number): string => key(point) + (bit ? `:bit${bit}` : "");
    this.terminalKeys = circuit.elements.map(e => {
      const explicit = internalNodes.get(e);
      if (explicit) return explicit;
      const pins = elementPins(e, circuit.flags), width = widths.get(root(key(e.start))) ?? 1;
      if (e.kind === "subcircuit" && pins.some(point => (widths.get(root(key(point))) ?? 1) > 1)) throw new Error("unsupported subcircuit bus port");
      if (e.kind === "wire") return [e.start, e.end].flatMap(point => Array.from({ length: width }, (_, bit) => laneKey(point, bit)));
      if (e.kind === "label") return Array.from({ length: width }, (_, bit) => laneKey(e.start, bit));
      if (e.kind === "switch" && pins.some(point => (widths.get(root(key(point))) ?? 1) > 1)) throw new Error("unsupported bus switch");
      if (e.kind === "adder" && e.params[1] === 2)
        return pins.map((point, pin) => laneKey(point, pin < 3 * e.params[0]! ? pin % e.params[0]! : 0));
      if (e.kind === "loadable-counter" && e.params[2] === 2)
        return pins.map((point, pin) => laneKey(point, pin < 2 * e.params[0]! ? e.params[0]! - 1 - pin % e.params[0]! : 0));
      if ((e.kind === "rom" || e.kind === "sram") && e.params[2] === 2) {
        const address = e.params[0]!, data = e.params[1]!, controls = e.kind === "sram" ? 2 : 1;
        return pins.map((point, pin) => laneKey(point, pin < controls ? 0 : pin < controls + address ? address + controls - 1 - pin : data - 1 - (pin - controls - address) % data));
      }
      if (e.kind === "multiplexer" && e.params[1] === 2) {
        const lanes = e.params[2]!, inputs = (2 ** e.params[0]!) * lanes;
        return pins.map((point, pin) => laneKey(point, pin < inputs ? pin % lanes : pin < inputs + e.params[0]! ? 0 : pin - inputs - e.params[0]!));
      }
      return pins.map((point, pin) => laneKey(point, e.kind === "binary-counter" && e.params[e.params[0]! + 3] === 2 && pin >= 2 && pin < e.params[0]! + 2 ? e.params[0]! + 1 - pin : ((e.kind === "digital-comparator" && e.params[1] === 2) || (e.kind === "latch" && e.params[e.params[0]! + 1] === 2)) && pin < 2 * e.params[0]! ? pin % e.params[0]! : e.kind === "bus-input" || e.kind === "instruction-display" || (e.kind === "decimal-display" && e.params[2] === 2) ? pin
        : e.kind === "bus-splitter" ? pin < pins.length / 2 ? pin : (pin - pins.length / 2) % e.params[1]! : 0));
    });
    const connectorEdges: ConnectorEdge[] = [];
    for (const [index, e] of circuit.elements.entries()) {
      const pins = this.terminalKeys[index]!, selected = closedSwitchPin(e);
      if (e.kind === "subcircuit") {
        pins.forEach((from, pin) => connectorEdges.push({ index, from, to: ports.get(index)![pin]!, a: pin, b: -1 }));
      } else if (e.kind === "wire" || e.kind === "bus-splitter") {
        const width = pins.length / 2;
        for (let bit = 0; bit < width; bit++) connectorEdges.push({ index, from: pins[bit]!, to: pins[bit + width]!, a: bit, b: bit + width });
      } else if (e.kind === "ground") connectorEdges.push({ index, from: pins[0]!, to: "ground", a: 0, b: -1 });
      else if (e.kind === "label" && !internalNodes.has(e)) pins.forEach((from, bit) => connectorEdges.push({ index, from, to: `label:${e.label}` + (bit ? `:bit${bit}` : ""), a: bit, b: -1 }));
      else if (selected >= 0) connectorEdges.push({ index, from: pins[0]!, to: pins[selected]!, a: 0, b: selected });
    }
    this.forest = connectorForest(connectorEdges);
    for (const edge of connectorEdges) union(edge.from, edge.to);
    // Coordinate unions above represent ideal conductors. This separate graph
    // finds electrical islands without shorting their component branches.
    const adjacency = new Map<string, Map<string, Set<number>>>();
    let connectingElement = -1;
    const connect = (a: string, b: string): void => {
      for (const [from, to] of [[a, b], [b, a]] as const) {
        if (!adjacency.has(from)) adjacency.set(from, new Map());
        const neighbors = adjacency.get(from)!;
        if (!neighbors.has(to)) neighbors.set(to, new Set());
        neighbors.get(to)!.add(connectingElement);
      }
    };
    const ground = root("ground");
    for (const [i, e] of circuit.elements.entries()) {
      connectingElement = i;
      if (e.kind === "logic-output" && e.flags & 4) {
        connect(root(this.terminalKeys[i]![0]!), ground);
        continue;
      }
      if (["text", "box", "line", "audio-output", "logic-output"].includes(e.kind)
        || e.kind === "probe" && !(e.params[0]! > 0)) continue;
      const pins = this.terminalKeys[i]!.map(root);
      if (e.kind === "bus-input") { pins.forEach(pin => connect(pin, ground)); continue; }
      if (e.kind === "subcircuit" || e.kind === "wire" || e.kind === "label" || e.kind === "bus-splitter") { pins.forEach(pin => connect(pin, pin)); continue; }
      if (e.kind === "switch" || e.kind === "current") {
        for (const pin of pins) connect(pin, pin);
        continue; // Current sources supply no return path; closed switches are unioned above.
      }
      if (e.kind === "analog-switch") {
        connect(pins[0]!, pins[1]!);
        if (e.type === "160") connect(pins[0]!, pins[2]!);
        connect(pins.at(-1)!, pins.at(-1)!); // The control draws no current.
        continue;
      }
      if (e.kind === "mosfet" || e.kind === "jfet") {
        connect(pins[0]!, e.kind === "jfet" ? pins[1]! : pins[0]!); // JFET gate-source junction; insulated MOS gate.
        connect(pins[1]!, pins[2]!);
        if (pins.length === 4) connect(pins[1]!, pins[3]!);
        continue;
      }
      if (e.kind === "relay") {
        for (let pole = 0; pole < e.params[0]!; pole++) {
          connect(pins[3 * pole]!, pins[3 * pole + 1]!); connect(pins[3 * pole]!, pins[3 * pole + 2]!);
          if (e.flags & 16) connect(pins[3 * pole]!, ground);
        }
        connect(pins.at(-2)!, pins.at(-1)!);
        continue;
      }
      if (e.kind === "wattmeter") {
        connect(pins[0]!, pins[1]!); connect(pins[2]!, pins[3]!);
        continue;
      }
      if (e.kind === "three-phase-motor") {
        for (let winding = 0; winding < 3; winding++) connect(pins[winding * 2]!, pins[winding * 2 + 1]!);
        continue;
      }
      if (e.kind === "tapped-transformer") {
        for (const [a, b] of tappedWindings) connect(pins[a]!, pins[b]!);
        continue;
      }
      if (e.kind === "transformer" || e.kind === "gyrator") {
        connect(pins[0]!, pins[2]!); connect(pins[1]!, pins[3]!);
        continue;
      }
      if (e.kind === "comparator" || e.kind === "phase-comparator") {
        connect(pins[0]!, pins[0]!); connect(pins[1]!, pins[1]!); connect(pins[2]!, ground);
        continue;
      }
      if (e.kind === "controlled-voltage" || e.kind === "controlled-current" || e.kind === "photocurrent") {
        for (const pin of pins) connect(pin, pin);
        if (e.kind === "controlled-voltage") connect(pins.at(-2)!, pins.at(-1)!);
        if (e.kind === "photocurrent") connect(pins[0]!, pins[1]!);
        continue;
      }
      if (e.kind === "current-conveyor") {
        connect(pins[0]!, ground); // X is a voltage output following Y.
        connect(pins[1]!, pins[1]!); // Y is a high-impedance voltage input.
        connect(pins[2]!, pins[2]!); // Z is an independent current output.
        continue;
      }
      if (e.kind === "vco") {
        connect(pins[0]!, pins[4]!);
        for (const pin of [1, 5]) connect(pins[pin]!, ground);
        connect(pins[2]!, pins[3]!);
        continue;
      }
      if (e.kind === "sram") {
        pins.forEach((pin, index) => connect(pin, index >= e.params[0]! + 2 && index < e.params[0]! + e.params[1]! + 2 ? ground : pin));
        continue;
      }
      if (e.kind === "rom") {
        pins.forEach((pin, index) => connect(pin, index > e.params[0]! ? ground : pin));
        continue;
      }
      if (e.kind === "adc" || e.kind === "dac") {
        pins.forEach((pin, index) => connect(pin, (e.kind === "dac" ? index === e.params[0] : index < e.params[0]!) ? ground : pin));
        continue;
      }
      if (e.kind === "multiplexer" || e.kind === "demultiplexer") {
        const outputs = e.kind === "multiplexer" && e.params[1] === 2 ? e.params[2]! : 1;
        pins.forEach((pin, index) => connect(pin, (e.kind === "multiplexer" ? index >= pins.length - outputs : index < 2 ** e.params[0]!) ? ground : pin));
        continue;
      }
      if (e.kind === "adder") {
        const bits = e.params[0]!;
        pins.forEach((pin, index) => connect(pin, (e.type === "HalfAdder" ? index < 2 : index >= 2 * bits && index < 3 * bits || index === 3 * bits + 1) ? ground : pin));
        continue;
      }
      if (e.kind === "digital-comparator") {
        pins.forEach((pin, index) => connect(pin, index >= 2 * e.params[0]! ? ground : pin));
        continue;
      }
      if (e.kind === "segment-decoder") {
        pins.forEach((pin, index) => connect(pin, index < 7 ? ground : pin));
        continue;
      }
      if (["inverter", "schmitt", "and", "nand", "or", "nor", "xor", "xnor"].includes(e.kind)) {
        pins.forEach((pin, index) => connect(pin, index === pins.length - 1 ? ground : pin));
        continue;
      }
      if (e.kind === "custom-logic") {
        pins.forEach((pin, index) => connect(pin, index >= e.customLogic!.inputs.length ? ground : pin));
        continue;
      }
      if (e.kind === "sequence-generator") {
        pins.forEach((pin, index) => connect(pin, index === 1 ? ground : pin));
        continue;
      }
      if (e.kind === "shift-register") {
        pins.forEach((pin, index) => connect(pin, (e.type === "PisoShift" ? index === 2 : index >= 2) ? ground : pin));
        continue;
      }
      if (e.kind === "latch") {
        pins.forEach((pin, index) => connect(pin, index >= e.params[0]! && index < 2 * e.params[0]! ? ground : pin));
        continue;
      }
      if (e.kind === "loadable-counter") {
        pins.forEach((pin, index) => connect(pin, index < e.params[0]! || index === 2 * e.params[0]! + 3 ? ground : pin));
        continue;
      }
      if (e.kind === "binary-counter" || e.kind === "decade") {
        pins.forEach((pin, index) => connect(pin, index >= 2 && index < 2 + e.params[0]! ? ground : pin));
        continue;
      }
      if (e.kind === "flip-flop") {
        const output = e.type !== "156" ? 1 : 3;
        pins.forEach((pin, i) => connect(pin, i === output || i === output + 1 ? ground : pin));
        continue;
      }
      if (e.kind === "led-matrix" || e.kind === "segment-display" && e.params[2] === 1) {
        for (const pin of pins.slice(0, -1)) connect(pin, pins.at(-1)!);
        continue;
      }
      if (e.kind === "timer" || e.kind === "transmission-line" || e.kind === "instruction-display" || e.kind === "decimal-display" || e.kind === "segment-display") {
        // Live terminal probes show no connectivity through the IC when
        // selecting references, even though its divider is stamped below.
        for (const pin of pins) connect(pin, pin);
        continue;
      }
      for (const pin of pins) connect(pins[0]!, pin);
      if (["rail", "sweep", "am-source", "fm-source", "logic-input", "opamp", "norton"].includes(e.kind))
        connect(pins[0]!, ground);
    }
    const initialCurrents = circuit.elements.map(e => e.kind === "current" ? e.params[0]! : e.kind === "inductor" ? e.params[1]! : 0);
    for (const [index, e] of circuit.elements.entries()) {
      if (!initialCurrents[index] && !(e.kind === "inductor" && e.params[2])) continue;
      const start = root(this.terminalKeys[index]![0]!), end = root(this.terminalKeys[index]![1]!);
      const visited = new Set([start]), pending = [start];
      for (let at = 0; at < pending.length && !visited.has(end); at++) {
        const from = pending[at]!;
        for (const [neighbor, owners] of adjacency.get(from) ?? []) {
          if (visited.has(neighbor) || [...owners].every(owner => {
            if (owner === index) return true;
            if (circuit.elements[owner]!.kind !== "inductor") return false;
            const current = initialCurrents[owner]! * (from === root(this.terminalKeys[owner]![0]!) ? -1 : 1);
            return Math.abs(current - (e.kind === "inductor" ? initialCurrents[index]! : 0)) > 1e-10;
          })) continue;
          visited.add(neighbor); pending.push(neighbor);
        }
      }
      // Live analysis disables open sources and resets unconnected inductor
      // histories in file order. Return-path winding currents must match in the
      // traversal direction; current sources have zero current during validation.
      if (!visited.has(end)) initialCurrents[index] = e.kind === "inductor" ? e.params[2]! : 0;
    }
    this.initialCurrents = initialCurrents;
    this.resetCurrents = initialCurrents.map((current, i) => circuit.elements[i]!.kind === "inductor" ? circuit.elements[i]!.params[2]! : current);
    const visited = new Set<string>();
    // With no explicit ground or rail, only the first voltage source supplies
    // the fallback reference. Additional floating islands use file node order.
    const firstSource = circuit.elements.some(e => ["ground", "rail", "sweep", "am-source", "fm-source", "logic-input", "bus-input"].includes(e.kind))
      ? undefined : circuit.elements.find(e => e.kind === "voltage");
    const weakGrounds: string[] = [];
    for (const point of firstSource ? [...this.terminalKeys[circuit.elements.indexOf(firstSource)]!, ...this.terminalKeys.flat()] : this.terminalKeys.flat()) {
      const candidate = root(point);
      if (!adjacency.has(candidate) || visited.has(candidate)) continue;
      const island = [candidate]; visited.add(candidate);
      for (let i = 0; i < island.length; i++) {
        for (const neighbor of adjacency.get(island[i]!)?.keys() ?? []) {
          if (visited.has(neighbor)) continue;
          visited.add(neighbor); island.push(neighbor);
        }
      }
      if (!island.includes(ground)) {
        if (firstSource && candidate === root(this.terminalKeys[circuit.elements.indexOf(firstSource)]![0]!)) union(candidate, ground);
        else weakGrounds.push(candidate);
      }
    }
    const ids = new Map<string, number>([[root("ground"), -1]]);
    const node = (point: string): number => {
      const value = root(point);
      if (!ids.has(value)) ids.set(value, ids.size - 1);
      return ids.get(value)!;
    };
    this.nodes = this.terminalKeys.map(pins => pins.map(node));
    let nodeCount = ids.size - 1;
    this.amplifierNodes = circuit.elements.map((e, i) => e.kind === "comparator"
      ? [this.nodes[i]![1]!, this.nodes[i]![0]!, nodeCount++] : e.kind === "norton"
        ? [this.nodes[i]![1]!, -1, this.nodes[i]![2]!] : this.nodes[i]!);
    this.junctionNodes = circuit.elements.map((e, i) => (e.type === "d" || e.type === "z" || e.kind === "led") && (e.params[6] ?? 0) > 0
      ? [nodeCount++, this.nodes[i]![1]!] : this.nodes[i]!);
    this.diacNodes = circuit.elements.map(e => e.kind === "diac" ? [nodeCount++, nodeCount++] : []);
    this.thyristorNodes = circuit.elements.map(e => e.kind === "scr" || e.kind === "triac" ? nodeCount++ : -1);
    this.nodeCount = nodeCount;
    this.weakGroundNodes = weakGrounds.map(point => ids.get(root(point))!);
    if (this.nodeCount > this.limits.maxNodes) throw new Error("circuit node limit exceeded");
    this.work += nodeCount + circuit.elements.length;
    if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
    this.nonlinear = circuit.elements.some(e => ["led-matrix", "photocurrent", "controlled-voltage", "controlled-current", "diode", "led", "transistor", "mosfet", "jfet", "triode", "scr", "triac", "diac", "opamp", "comparator", "norton"].includes(e.kind) || e.kind === "segment-display" && e.params[2] === 1);
    // Ideal voltage branches and capacitors cannot impose conflicting saved
    // voltages around a lossless loop. Match the imported simulator's 0.1 Ω
    // series resistance on the first capacitor in each such loop.
    const idealParents = Int32Array.from({ length: this.nodeCount + 1 }, (_, i) => i);
    const idealRoot = (node: number): number => {
      let id = node + 1;
      while (idealParents[id] !== id) { idealParents[id] = idealParents[idealParents[id]!]!; id = idealParents[id]!; }
      return id;
    };
    for (const [i, e] of circuit.elements.entries()) if (e.kind === "ammeter")
      idealParents[idealRoot(this.nodes[i]![0]!)] = idealRoot(this.nodes[i]![1]!);
    for (const [i, e] of circuit.elements.entries()) if (e.kind === "wattmeter")
      idealParents[idealRoot(this.nodes[i]![2]!)] = idealRoot(this.nodes[i]![3]!);
    // A pure short discharges an ideal capacitor on import and Reset. Explicit series
    // resistance preserves its stored charge and permits a finite discharge.
    this.initialCapacitorVoltages = circuit.elements.map((e, i) => e.kind === "capacitor"
      ? !e.params[2] && idealRoot(this.nodes[i]![0]!) === idealRoot(this.nodes[i]![1]!) ? 0 : e.params[1]! : 0);
    this.resetCapacitorVoltages = circuit.elements.map((e, i) => e.kind === "capacitor"
      ? !e.params[2] && idealRoot(this.nodes[i]![0]!) === idealRoot(this.nodes[i]![1]!) ? 0 : e.params[3]! : 0);
    for (const [i, e] of circuit.elements.entries()) {
      if (e.kind === "bus-input") for (const node of this.nodes[i]!) idealParents[idealRoot(node)] = idealRoot(-1);
      if (["voltage", "rail", "sweep", "am-source", "fm-source", "logic-input"].includes(e.kind) && !e.params[6])
        idealParents[idealRoot(this.nodes[i]![0]!)] = idealRoot(this.nodes[i]![1] ?? -1);
    }
    const series = circuit.elements.map(e => e.kind === "capacitor" ? e.params[2] ?? 0 : 0);
    for (let i = circuit.elements.length - 1; i >= 0; i--) {
      if (!["capacitor", "crystal"].includes(circuit.elements[i]!.kind) || series[i]) continue;
      const a = idealRoot(this.nodes[i]![0]!), b = idealRoot(this.nodes[i]![1]!);
      if (a === b) series[i] = 0.1;
      else idealParents[a] = b;
    }
    this.capacitorResistance = series;
    let size = this.nodeCount;
    this.sourceIndices = circuit.elements.map(e => {
      const count = e.kind === "custom-logic" ? e.customLogic!.triState ? 0 : e.customLogic!.outputs.length : e.kind === "loadable-counter" ? e.params[0]! + 1 : e.kind === "adder" ? e.params[0]! + 1 : e.kind === "digital-comparator" ? 3 : e.kind === "bus-input" ? e.params[0]! : e.kind === "shift-register" ? e.type === "PisoShift" ? 1 : e.params[0]! : e.kind === "dac" ? 1 : e.kind === "adc" ? e.params[0]! : e.kind === "multiplexer" ? e.params[1] === 2 ? e.params[2]! : 1 : e.kind === "demultiplexer" ? 2 ** e.params[0]! : e.kind === "segment-decoder" ? 7 : e.kind === "vco" ? 3 : e.kind === "flip-flop" ? 2 : (e.kind === "decade" || e.kind === "binary-counter" || e.kind === "latch") ? e.params[0]! : ["battery", "sequence-generator", "controlled-voltage", "photocurrent", "ammeter", "wattmeter", "voltage", "rail", "sweep", "am-source", "fm-source", "opamp", "comparator", "norton", "phase-comparator", "current-conveyor", "logic-input", "inverter", "schmitt", "and", "nand", "or", "nor", "xor", "xnor"].includes(e.kind) ? 1 : 0;
      const offset = size; size += count; return count ? offset : -1;
    });
    for (const [i, e] of circuit.elements.entries()) if ((!internalNodes.has(e) || e.type === "UJTCurrent") && e.label && ["label", "probe", "ammeter"].includes(e.kind)) {
      const key = `${e.kind === "ammeter" ? "i" : "v"}:${e.label}`;
      if (this.expressionReferences.has(key) && e.kind !== "label") throw new Error(`ambiguous controlled reference '${e.label}'`);
      this.expressionReferences.set(key, i);
    }
    this.size = size;
    if (size > this.limits.maxMatrixSize) throw new Error("circuit matrix size limit exceeded");
    const relayLabels = new Map<string, number>();
    for (const [i, e] of circuit.elements.entries()) if (e.kind === "relay-coil") {
      if (relayLabels.has(e.label)) throw new Error(`multiple relay coils named '${e.label}' are not supported`);
      relayLabels.set(e.label, i);
    }
    for (const [i, e] of circuit.elements.entries()) if (e.kind === "relay-contact" && relayLabels.has(e.label)) this.relayLinks.set(i, relayLabels.get(e.label)!);
    this.state = this.initialState();
    this.scopeHistory = new ScopeHistory(circuit, this.limits.maxScopeSamples);
    this.solution = new Float64Array(size);
    this.initialDigital = circuit.elements.map(e => e.kind === "flip-flop" ? (e.params[0]! > 2.5 ? 1 : 0) | (e.params[1]! > 2.5 ? 2 : 0)
      : e.kind === "schmitt" ? 1
      : e.kind === "shift-register" ? e.params[1]!
      : e.kind === "latch" || e.kind === "decade" ? e.params.slice(1, e.params[0]! + 1).reduce((word, v, bit) => word + (v > 2.5 ? 2 ** bit : 0), 0)
      : e.kind === "binary-counter" || e.kind === "loadable-counter" ? e.params.slice(3, 3 + e.params[0]!).reduce((value, v) => 2 * value + (v > 2.5 ? 1 : 0), 0) : 0);
    for (const [i, e] of circuit.elements.entries()) if (e.kind === "rom" || e.kind === "sram") {
      const words = new Map<number, number>();
      for (let p = 3; p < e.params.length; p += 2) words.set(e.params[p]!, e.params[p + 1]!);
      this.memoryWords.set(i, words);
    }
    for (const [i, e] of circuit.elements.entries()) if (e.customLogic) this.customLogic.set(i, {
      // Import emits saved bits first; Reset evaluates cleared pins immediately.
      ready: false, previous: Array(e.customLogic.inputs.length + e.customLogic.outputs.length).fill(false),
      outputs: e.params.slice(1).map(v => v > 2.5), disabled: e.customLogic.outputs.map(() => false)
    });
    this.digital = [...this.initialDigital];
    // A high clock on load is an initial level, not a rising edge.
    this.clockHigh = circuit.elements.map(() => true);
    for (const [i, e] of circuit.elements.entries()) if (e.kind === "sweep")
      this.sweeps.set(i, { phase: 0, frequency: e.params[0]!, direction: 1 });
  }

  private expressionValue(index: number, solution: Float64Array, timeStep: number): ExpressionValue & { inputs: ReadonlyMap<string, number> } {
    const element = this.solverCircuit.elements[index]!;
    this.work += (element.label.length + element.params[0]!) * Math.max(1, this.size);
    if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
    const inputs = new Map<string, number>();
    const inputGradients = new Map<string, ReadonlyMap<number, number>>();
    for (let pin = 0; pin < element.params[0]!; pin++) {
      const node = this.nodes[index]![pin]!;
      inputs.set(String.fromCharCode(97 + pin), node < 0 ? 0 : solution[node]!);
      inputGradients.set(String.fromCharCode(97 + pin), new Map(node < 0 ? [] : [[node, 1]]));
    }
    if (element.kind === "photocurrent") {
      // Measured optical transfer: milliamps in, microamps of NPN base drive.
      // The two measured fits have a real discontinuity at 3 mA.
      const source = this.sourceIndices[index]!, current = solution[source]!;
      inputs.clear(); inputs.set("current", current);
      const transfer = (amperes: number): number => {
        const x = amperes * 1000;
        const coefficients = x <= 3 ? [-.52 / 7, 2.55112 / 7, 53.84288 / 7, -31.2 / 7, 8.32 / 7, -.832 / 7]
          : [-10.53, 12.26286, -1.162782, .0569349, -.00134745255, .00001215];
        let value = 0;
        for (let i = coefficients.length - 1; i >= 0; i--) value = value * x + coefficients[i]!;
        return Math.max(0, Math.min(100, value)) * element.params[1]! * 1e-6;
      };
      const value = transfer(current);
      // Public CCCS feedback controls identify a backward 1 uA difference.
      // Its finite tangent changes startup even when the final DC curve agrees.
      const slope = (value - transfer(current - 1e-6)) / 1e-6;
      const gradient = new Map([[source, Math.abs(slope) < 1e-6 ? slope > 0 ? 1e-6 : -1e-6 : slope]]);
      return { value, gradient, inputs };
    }

    const evaluate = (shiftedInput = "", shift = 0): ExpressionValue => evaluateExpression(element.expression!, (name, reference) => {
      if (reference === undefined) {
        if (name === "t") return { value: this.state.time, gradient: new Map() };
        if (name === "timestep") return { value: timeStep, gradient: new Map() };
        if (name === "lastoutput") return { value: this.expressionOutputs.get(index) ?? 0, gradient: new Map() };
        const pin = name.charCodeAt(0) - 97;
        if (pin >= element.params[0]!) throw new Error(`unavailable controlled input '${name}'`);
        const node = this.nodes[index]![pin]!;
        const value = (node < 0 ? 0 : solution[node]!) - (name === shiftedInput ? shift : 0);
        return { value, gradient: new Map() };
      }
      const current = name === "i" || name === "didt", derivative = name === "dvdt" || name === "didt";
      const other = this.expressionReferences.get(`${current ? "i" : "v"}:${reference}`);
      if (other === undefined) throw new Error(`unknown controlled reference '${reference}'`);
      const pins = this.nodes[other]!, gradient = new Map<number, number>(), scale = derivative ? 1 / timeStep : 1;
      let value = 0;
      if (current) {
        const node = this.sourceIndices[other]!;
        value = solution[node]!; gradient.set(node, 1);
      } else for (const [pin, node] of pins.entries()) {
        if (node < 0) continue;
        const sign = pin === 0 ? 1 : -1;
        value += sign * solution[node]!; gradient.set(node, (gradient.get(node) ?? 0) + sign);
      }
      inputs.set(`${name}:${reference}`, value);
      inputGradients.set(`${name}:${reference}`, gradient);
      if (`${name}:${reference}` === shiftedInput) value -= shift;
      if (derivative) value -= this.state.elements[other]![current ? "current" : "voltage"];
      return { value: value * scale, gradient: new Map() };
    });
    const result = evaluate();
    const gradient = new Map<number, number>(), previous = this.expressionGuesses.get(index);
    // Public feedback controls use the preceding Newton input as the other
    // end of each secant, with a 1 uV difference when the input barely moves.
    // Perturb each input separately, including aliased pins and named references.
    for (const [name, value] of inputs) {
      const delta = value - (previous?.get(name) ?? 0), difference = Math.abs(delta) < 1e-6 ? 1e-6 : delta;
      const slope = (result.value - evaluate(name, difference).value) / difference;
      const positive = element.kind === "controlled-current" ? slope >= 0 : slope > 0;
      const conductance = Math.abs(slope) < 1e-6 ? positive ? 1e-6 : -1e-6 : slope;
      for (const [node, scale] of inputGradients.get(name)!)
        gradient.set(node, (gradient.get(node) ?? 0) + conductance * scale);
    }
    return { value: result.value, gradient, inputs };
  }

  private initialState(): CircuitState {
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "relay-coil") {
      const previous = this.relayCoils.get(i);
      this.relayCoils.set(i, { stage: previous?.stage ?? e.params[7]!, position: previous?.position ?? e.params[8]!, filtered: 0, changed: previous?.changed ?? 0 });
    }
    this.tailCharges.clear();
    this.batteries.clear(); this.threePhaseMotors.clear();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "battery")
      this.batteries.set(i, { voltage: 0, current: 0 });
    this.gateDelays.clear();
    this.expressionOutputs.clear();
    this.expressionGuesses.clear();
    this.scrResistances.clear();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "scr") this.scrResistances.set(i, 1e6);
    this.wattmeters.clear();
    this.crystals.clear(); this.relays.clear(); this.parallelLoads.clear(); this.varactorCurrents.clear();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.type === "176") this.varactorCurrents.set(i, 0);
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.type === "PisoShift")
      this.parallelLoads.set(i, { high: true, output: e.params[2]! > 2.5 ? 5 : 0 });
    this.fmPhases.clear();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "fm-source")
      this.fmPhases.set(i, { cycles: 0, time: 0 });
    this.antennaPhases.clear();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.type === "A" && e.params[0]) this.antennaPhases.set(i, 0);
    this.noise.clear(); this.noiseRandom = 0x6d2b79f5;
    this.amplifierRandom = 1;
    for (const [i, e] of this.solverCircuit.elements.entries()) if ((e.kind === "rail" || e.kind === "voltage") && e.type !== "A" && e.params[0] === 6)
      this.noise.set(i, 0);
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "relay")
      this.relays.set(i, { position: e.params[9] === 2 ? .5 : e.params[9]!, target: e.params[9] === 1 ? 1 : 0, contact: e.params[9]! });
    this.transmissionLines.clear(); this.delaySamples = 0; this.transmissionTime = 0;
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "transmission-line") {
      const intervals = Math.floor(e.params[0]! / this.solverCircuit.timeStep);
      if (intervals < 1) throw new Error("transmission line delay must be at least one circuit time step");
      this.transmissionLines.set(i, { delay: intervals, samples: [], head: 0, incoming: [0, 0] });
    }
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "wattmeter")
      this.wattmeters.set(i, { sum: 0, cycleSum: 0, cycleSteps: 0, minimum: 0, maximum: 0, threshold: 0, above: false, crossed: false });
    // CompositeElm.reset resets the crystal's capacitors to 1 mV and inductor to 0 A.
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "crystal")
      this.crystals.set(i, { parallelCurrent: 0, seriesVoltage: this.resetBias ? .001 : e.params[5]!, seriesCurrent: this.resetBias ? 0 : e.params[6]!, inductorVoltage: 0 });
    return { time: 0, elements: this.solverCircuit.elements.map((e, i) => ({
      // Reset clears the electrical solution while the display keeps its afterglow.
      ...(e.kind === "led-matrix" ? { ledBrightness: this.state?.elements[i]?.ledBrightness ?? Array(e.params[0]! * e.params[1]!).fill(0) } : {}),
      ...(e.kind === "wattmeter" ? { averagePower: 0 } : {}),
      // Import preserves saved heat; LampElm.reset restores ambient temperature and resistance.
      ...(e.kind === "lamp" ? {
        temperature: this.resetBias ? 300 : e.params[0]!,
        resistance: lampResistance(this.resetBias ? 300 : e.params[0]!, e.params)
      } : {}),
      ...(e.kind === "three-phase-motor" ? { angularVelocity: 0, rotorAngle: this.state?.elements[i]?.rotorAngle ?? 0, windingCharges: [0, 0, 0] } : {}),
      ...(e.kind === "dc-motor" ? { angularVelocity: 0, rotorAngle: this.state?.elements[i]?.rotorAngle ?? e.params[7]! } : {}),
      ...(e.kind === "battery" ? { stateOfCharge: Math.min(1, e.params[this.resetBias ? 4 : 5]!) } : {}),
      voltage: e.type === "176" ? e.params[1]! : e.kind === "capacitor" ? this.initialCapacitorVoltages[i]! : e.kind === "crystal" ? this.resetBias ? .001 : e.params[4]! : 0,
      ...(e.kind === "relay" ? { relayPosition: this.relays.get(i)!.position } : {}),
      ...(e.kind === "relay-coil" ? { relayPosition: this.relayCoils.get(i)!.position } : {}),
      // Unlinked contacts import their saved position; Reset closes them.
      ...(e.kind === "relay-contact" && !this.relayLinks.has(i) ? { relayPosition: this.resetBias || e.params[2] === 0 ? 1 : 0 } : {}),
      current: e.kind === "relay-coil" ? this.resetBias ? 0 : e.params[1]! : e.kind === "relay" ? e.params[2]! : e.kind === "inductor" ? this.initialCurrents[i]! : 0,
      // MemristorElm.reset clears only the doped width, retaining current for
      // the next boundary update and cached resistance until the next step.
      ...(e.kind === "memristor" ? {
        dopedWidth: this.resetBias ? 0 : e.params[2]!,
        resistance: this.resetBias ? this.state.elements[i]!.resistance!
          : e.params[0]! * (e.params[2]! / e.params[3]!) + e.params[1]! * (1 - e.params[2]! / e.params[3]!),
        current: this.resetBias ? this.state.elements[i]!.current : 0
      } : {}),
      // FuseElm.reset clears heat/trip state but retains current for the next thermal update.
      ...(e.kind === "fuse" ? {
        fuseHeat: this.resetBias ? 0 : e.params[2]!,
        fuseBlown: !this.resetBias && Boolean(e.params[3]),
        current: this.resetBias ? this.state.elements[i]!.current : 0
      } : {}),
      voltages: this.nodes[i]!.map(() => 0),
      // Live analysis clears saved winding currents when any terminal
      // shares the ground node. A zero-volt rail retains a separate node.
      // Reset clears both transformer types instead of reusing saved currents.
      currents: e.kind === "tapped-transformer" && !this.state && !this.nodes[i]!.includes(-1)
        ? [e.params[2]!, -e.params[2]!, e.params[3]!, e.params[4]! - e.params[3]!, -e.params[4]!]
        : e.kind === "transformer" && !this.state && !this.nodes[i]!.includes(-1)
        ? [e.params[2]!, e.params[3]!, -e.params[2]!, -e.params[3]!] : this.nodes[i]!.map(() => 0), charge: 0
    })) };
  }

  reset(): void {
    this.resetBias = true;
    this.initialCurrents = this.resetCurrents;
    this.initialCapacitorVoltages = this.resetCapacitorVoltages;
    // Reset clears optical junction bias but retains the current sensor's last
    // sample. Loaded public controls start with the corresponding base drive.
    const solution = new Float64Array(this.size);
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "photocurrent")
      solution[this.sourceIndices[i]!] = this.solution[this.sourceIndices[i]!]!;
    this.state = this.initialState(); this.solution = solution; this.steps = 0; this.work = 0;
    this.adaptiveTimeStep = this.circuit.timeStep; this.quickSteps = 0;
    for (const state of this.customLogic.values()) {
      state.ready = true; state.previous.fill(false); state.outputs.fill(false); state.disabled.fill(false);
    }
    this.scopeHistory.reset();
    // Schmitt reset clears terminal voltages but keeps its hysteresis latch.
    this.digital = this.initialDigital.map((initial, i) => this.solverCircuit.elements[i]!.kind === "schmitt" ? this.digital[i]! : initial);
    this.clockHigh.fill(true);
    for (const [i, sweep] of this.sweeps) { sweep.phase = 0; sweep.frequency = this.solverCircuit.elements[i]!.params[0]!; sweep.direction = 1; }
  }

  /** Partial-pivot Gaussian elimination for the modified nodal equations. */
  private solve(matrix: Float64Array[], rhs: Float64Array): Float64Array {
    const n = rhs.length;
    // Pivot search, ratio checks and back substitution always scan these rows.
    this.work += 3 * n * (n - 1) / 2 + 8 * n;
    if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
    for (let column = 0; column < n; column++) {
      let pivot = column;
      for (let row = column + 1; row < n; row++)
        if (Math.abs(matrix[row]![column]!) > Math.abs(matrix[pivot]![column]!)) pivot = row;
      if (Math.abs(matrix[pivot]![column]!) < 1e-18) throw new Error("singular circuit: floating node or conflicting ideal sources");
      [matrix[column], matrix[pivot]] = [matrix[pivot]!, matrix[column]!];
      [rhs[column], rhs[pivot]] = [rhs[pivot]!, rhs[column]!];
      for (let row = column + 1; row < n; row++) {
        const ratio = matrix[row]![column]! / matrix[column]![column]!;
        if (!ratio) continue;
        // Charge only the elimination rows that run, before entering their loop.
        this.work += 2 * (n - column);
        if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
        for (let k = column + 1; k < n; k++) matrix[row]![k] = matrix[row]![k]! - ratio * matrix[column]![k]!;
        rhs[row] = rhs[row]! - ratio * rhs[column]!;
      }
    }
    const result = new Float64Array(n);
    for (let row = n - 1; row >= 0; row--) {
      let value = rhs[row]!;
      for (let column = row + 1; column < n; column++) value -= matrix[row]![column]! * result[column]!;
      result[row] = value / matrix[row]![row]!;
      if (!Number.isFinite(result[row])) throw new Error("circuit numerical overflow");
    }
    return result;
  }

  snapshot(): CircuitState {
    return { time: this.state.time, elements: this.state.elements.slice(0, this.circuit.elements.length).map(e => ({ ...e, voltages: [...e.voltages], currents: [...e.currents],
      ...(e.voltageProfile ? { voltageProfile: [...e.voltageProfile] } : {}),
      ...(e.windingCharges ? { windingCharges: [...e.windingCharges] } : {}),
      ...(e.ledBrightness ? { ledBrightness: [...e.ledBrightness] } : {}) })),
      ...(this.solverCircuit.scopes?.length ? { scopes: this.scopeHistory.snapshot() } : {}) };
  }

  step(timeStep = this.solverCircuit.timeStep): CircuitState {
    this.integrate(timeStep);
    return this.snapshot();
  }

  private integrate(timeStep: number): number {
    if (!Number.isFinite(timeStep) || timeStep <= 0 || timeStep > this.solverCircuit.timeStep)
      throw new Error("simulation time step must be positive and no larger than the circuit time step");
    if (!((this.circuit.flags ?? 0) & 64)) {
      if (!this.attempt(timeStep, this.limits.maxIterations)) throw new Error("circuit did not converge within the iteration limit");
      return timeStep;
    }
    const completed = this.state, minimum = this.circuit.minimumTimeStep ?? 5e-11;
    timeStep = Math.min(timeStep, this.adaptiveTimeStep);
    const requestedStep = timeStep;
    for (;;) {
      // Only these histories mutate before Newton convergence. Electrical,
      // mechanical and scope state is committed after a successful solve.
      const previous = { expressionGuesses: new Map(this.expressionGuesses), tailCharges: new Map(this.tailCharges),
        memoryWords: new Map([...this.memoryWords].map(([i, words]) => [i, new Map(words)])),
        transmissionLines: new Map([...this.transmissionLines].map(([i, line]) => [i, { ...line }])),
        delaySamples: this.delaySamples, steps: this.steps, amplifierRandom: this.amplifierRandom };
      this.work += this.expressionGuesses.size + this.tailCharges.size + this.transmissionLines.size
        + [...this.memoryWords.values()].reduce((sum, words) => sum + words.size, 0);
      const retry = timeStep / 2 >= minimum;
      let iterations: number;
      try {
        // At equality CircuitJS gives the larger step the full iteration allowance.
        iterations = this.attempt(timeStep, Math.min(this.limits.maxIterations, timeStep / 2 > minimum ? 99 : this.limits.maxIterations));
      } catch (error) {
        Object.assign(this, previous); this.state = completed;
        throw error;
      }
      if (iterations) {
        this.quickSteps = iterations < 3 ? this.quickSteps + 1 : 0;
        this.adaptiveTimeStep = timeStep === requestedStep ? Math.max(timeStep, this.adaptiveTimeStep) : timeStep;
        if (this.quickSteps >= 3) {
          this.adaptiveTimeStep = Math.min(this.circuit.timeStep, this.adaptiveTimeStep * 2);
          this.quickSteps = 0;
        }
        return timeStep;
      }
      Object.assign(this, previous); this.quickSteps = 0;
      if (!retry) {
        this.state = completed;
        throw new Error("circuit did not converge within the iteration limit");
      }
      this.state = completed;
      timeStep /= 2;
    }
  }

  private attempt(timeStep: number, maxIterations: number): number {
    if (++this.steps > this.limits.maxSteps) throw new Error("circuit step limit exceeded");
    // Each port launches V + Z*I; the opposite port receives that wave after
    // the imported delay, rounded down to whole circuit intervals. Timestamps
    // also preserve travel time when advance() ends with a shorter interval.
    // Measure this clock in intervals so full steps have no accumulated drift.
    for (const line of this.transmissionLines.values()) {
      const target = this.transmissionTime - line.delay;
      const roundoff = Number.EPSILON * Math.max(this.transmissionTime, line.delay) * 8;
      while (line.samples[line.head] && line.samples[line.head]!.time <= target + roundoff) {
        const sample = line.samples[line.head++]!;
        line.incoming = [sample.right, sample.left]; this.delaySamples--;
      }
      if (line.head > 1024 && line.head * 2 > line.samples.length) {
        line.samples = line.samples.slice(line.head); line.head = 0;
      }
      this.work += 66 * Math.max(1, Math.ceil(Math.log2(line.samples.length + 1)));
    }
    if (this.delaySamples + this.transmissionLines.size > this.limits.maxDelaySamples)
      throw new Error("circuit delay history limit exceeded");
    const fuses = new Map(this.byKind.get("fuse")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const previous = this.state.elements[i]!;
      const fuseHeat = Math.max(0, previous.fuseHeat! + timeStep * (previous.current ** 2 - e.params[1]! / 3));
      if (!Number.isFinite(fuseHeat)) throw new Error("fuse heat numerical overflow");
      const fuseBlown = previous.fuseBlown! || fuseHeat > e.params[1]!;
      return [i, { fuseHeat, fuseBlown, resistance: fuseBlown ? 1e9 : e.params[0]! }] as const;
    }));
    const lamps = new Map(this.byKind.get("lamp")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const previous = this.state.elements[i]!, resistance = lampResistance(previous.temperature!, e.params);
      const capacity = .000157 * e.params[1]!;
      // Resistance precedes heating; the previous electrical interval supplies
      // heat, then the updated filament cools towards the measured 300 K ambient.
      let temperature = previous.temperature! + previous.voltage * previous.current * timeStep / (capacity * e.params[3]! / .4);
      temperature -= (temperature - 300) * timeStep / (capacity * e.params[4]! / .4 * 2600 / e.params[1]!);
      if (!Number.isFinite(resistance) || !Number.isFinite(temperature) || temperature <= 0)
        throw new Error("invalid lamp temperature or resistance");
      return [i, { temperature, resistance }] as const;
    }));
    // Junction capacitance uses the previous completed voltage and retains
    // its own trapezoidal current, independently of the parallel diode.
    const varactors = new Map([...this.varactorCurrents].map(([i, current]) => {
      const e = this.solverCircuit.elements[i]!, voltage = this.state.elements[i]!.voltage;
      const capacitance = e.params[2]! / Math.sqrt(1 - Math.min(voltage, 0) / e.params[0]!);
      const conductance = 2 * capacitance / timeStep;
      return [i, { conductance, source: -voltage * conductance - current }];
    }));
    // A crystal is Cp in parallel with Cs, L and R in series. Its internal
    // devices always use trapezoidal integration; outer flags control display.
    const crystals = new Map([...this.crystals].map(([i, history]) => {
      const e = this.solverCircuit.elements[i]!, previous = this.state.elements[i]!;
      const parallelResistance = timeStep / (2 * e.params[0]!), seriesResistance = timeStep / (2 * e.params[1]!);
      const inductorResistance = 2 * e.params[2]! / timeStep;
      const parallelConductance = 1 / (parallelResistance + this.capacitorResistance[i]!);
      const parallelSource = -parallelConductance * (previous.voltage + (parallelResistance - this.capacitorResistance[i]!) * history.parallelCurrent);
      // Live impulse/loaded probes expose an additional 1 Ω in the motional
      // path, including when the serialized R is changed independently.
      const seriesConductance = 1 / (seriesResistance + inductorResistance + e.params[3]! + 1);
      const seriesSource = -seriesConductance * (history.seriesVoltage + (this.steps === 1 ? 0 : seriesResistance * history.seriesCurrent)
        - inductorResistance * history.seriesCurrent - history.inductorVoltage);
      return [i, { parallelConductance, parallelSource, seriesConductance, seriesSource, seriesResistance, inductorResistance }] as const;
    }));
    const memristors = new Map(this.byKind.get("memristor")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const previous = this.state.elements[i]!, fraction = previous.dopedWidth! / e.params[3]!;
      // The measured model samples resistance before advancing the doped
      // boundary with the previous step's current: dw/dt = mobility*Ron*I/D.
      const resistance = e.params[0]! * fraction + e.params[1]! * (1 - fraction);
      const change = e.params[4]! * e.params[0]! * previous.current / e.params[3]! * timeStep;
      if (!Number.isFinite(change)) throw new Error("circuit numerical overflow");
      const dopedWidth = Math.max(0, Math.min(e.params[3]!, previous.dopedWidth! + change));
      return [i, { resistance, dopedWidth }] as const;
    }));
    const relayCoils = new Map([...this.relayCoils].map(([i, previous]) => {
      const e = this.solverCircuit.elements[i]!, decay = Math.exp(-timeStep / .001);
      const coil = { ...previous, filtered: previous.filtered * decay + Math.abs(this.state.elements[i]!.current) * (1 - decay) };
      const now = this.state.time, type = e.params[6]!;
      if (coil.stage === 0 && coil.filtered > e.params[2]!) { coil.stage = 1; coil.changed = now; }
      else if (coil.stage === 1) {
        if (coil.filtered < e.params[4]!) coil.stage = 0;
        else if (now - coil.changed > (type === 2 ? 0 : e.params[5]!)) { coil.stage = 2; coil.position = type === 3 ? 1 - coil.position : 1; }
      } else if (coil.stage === 2 && coil.filtered < e.params[4]!) { coil.stage = 3; coil.changed = now; }
      else if (coil.stage === 3) {
        if (coil.filtered > e.params[2]!) coil.stage = 2;
        else if (now - coil.changed > (type === 1 ? 0 : e.params[5]!)) { coil.stage = 0; if (type !== 3) coil.position = 0; }
      }
      this.work += 32;
      return [i, coil] as const;
    }));
    const relayContacts = new Map(this.byKind.get("relay-contact")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const coil = relayCoils.get(this.relayLinks.get(i)!);
      return [i, coil ? Boolean(coil.position) !== Boolean(e.flags & 2) : this.state.elements[i]!.relayPosition === 1] as const;
    }));
    const relays = new Map([...this.relays].map(([i, previous]) => {
      const e = this.solverCircuit.elements[i]!, coil = Math.abs(this.state.elements[i]!.current);
      const target = coil > e.params[5]! ? 1 : coil < e.params[7]! ? 0 : previous.target;
      // The threshold step releases the old contact; arm travel starts on the
      // following interval. An imported open contact starts halfway across.
      const position = target !== previous.target ? previous.position : Math.max(0, Math.min(1,
        previous.position + Math.sign(target - previous.position) * timeStep / e.params[8]!));
      const contact = target !== previous.target || position > 0 && position < 1 ? 2 : position;
      const inductive = e.params[1]! / timeStep, conductance = 1 / (inductive + e.params[6]!);
      return [i, { position, target, contact, conductance, source: this.state.elements[i]!.current * inductive * conductance }] as const;
    }));
    const threePhaseMotors = new Map(this.byKind.get("three-phase-motor")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const previous = this.state.elements[i]!, rotor = this.threePhaseMotors.get(i) ?? { d: 0, q: 0, speed: 0 };
      const ia = previous.currents[0]!, ib = previous.currents[2]!, ic = previous.currents[4]!;
      const sd = (2 * ia - ib - ic) / 3, sq = (ib - ic) / Math.sqrt(3), zero = (ia + ib + ic) / 3;
      const [rs, rr, ls, lr, lm, friction, inertia] = e.params as readonly [number, number, number, number, number, number, number];
      // Public loaded controls identify explicit mechanical sampling, followed
      // by backward-Euler coupled stator/rotor windings in d/q coordinates.
      // Native torque and quadrature back-EMF use phase A, including its common-mode current.
      const torque = 1.5 * lm * (ia * rotor.q - sq * rotor.d);
      const speed = (1 - friction * timeStep / inertia) * rotor.speed + 6 * torque * timeStep / inertia;
      const a = ls / timeStep + rs, c = lr / timeStep + rr, m = lm / timeStep, determinant = a * c - m * m;
      const rd = (lm * sd + lr * rotor.d) / timeStep + speed * (lr * rotor.q + lm * sq) / 1.5;
      const rq = (lm * sq + lr * rotor.q) / timeStep - speed * (lr * rotor.d + lm * ia) / 1.5;
      const hd = (c * (ls * sd + lm * rotor.d) / timeStep - m * rd) / determinant;
      const hq = (c * (ls * sq + lm * rotor.q) / timeStep - m * rq) / determinant;
      const h0 = ls / timeStep * zero / a, conductance = c / determinant, common = (1 / a - conductance) / 3;
      return [i, { conductance, common, sources: [hd + h0, -.5 * hd + Math.sqrt(3) / 2 * hq + h0,
        -.5 * hd - Math.sqrt(3) / 2 * hq + h0], rd, rq, c, m, speed }] as const;
    }));
    const tappedTransformers = new Map(this.byKind.get("tapped-transformer")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const coupling = e.params[5]!, previous = this.state.elements[i]!, trapezoidal = !(e.flags & 2);
      const turns = [1, e.params[1]! / 2, e.params[1]! / 2];
      // Invert L = D * ((1-k)I + kJ) * D, with D containing each winding's
      // square-root inductance. Both secondary halves have half the turns.
      const factor = timeStep / ((trapezoidal ? 2 : 1) * e.params[0]! * (1 - coupling) * (1 + 2 * coupling));
      const conductances = turns.map((a, row) => turns.map((b, col) => factor * (row === col ? 1 + coupling : -coupling) / (a * b)));
      const history = [previous.currents[0]!, previous.currents[2]!, -previous.currents[4]!];
      const sources = conductances.map((row, winding) => history[winding]! + (trapezoidal
        ? row.reduce((sum, g, port) => sum + g * (previous.voltages[tappedWindings[port]![0]]! - previous.voltages[tappedWindings[port]![1]]!), 0) : 0));
      return [i, { conductances, sources }] as const;
    }));
    const transformers = new Map(this.byKind.get("transformer")?.map(i => {
      const e = this.solverCircuit.elements[i]!;
      const ratio = e.params[1]!, previous = this.state.elements[i]!, trapezoidal = !(e.flags & 2);
      let inductance = e.params[0]!, coupling = e.params[4]!;
      if (e.params[6]! > 0) {
        // Only shared core flux saturates; leakage inductance remains fixed.
        const magnetizing = previous.currents[0]! + ratio * previous.currents[1]!;
        const core = inductance * coupling / (1 + (magnetizing / e.params[6]!) ** 2);
        inductance = inductance * (1 - coupling) + core;
        coupling = core / inductance;
      }
      // Invert the two-winding inductance matrix. Mutual inductance is k*sqrt(L1*L2).
      const primary = timeStep / ((trapezoidal ? 2 : 1) * inductance * (1 - coupling * coupling));
      const mutual = -primary * coupling / ratio, secondary = primary / (ratio * ratio);
      const v1 = trapezoidal ? previous.voltages[0]! - previous.voltages[2]! : 0;
      const v2 = trapezoidal ? previous.voltages[1]! - previous.voltages[3]! : 0;
      return [i, { primary, mutual, secondary,
        source1: previous.currents[0]! + primary * v1 + mutual * v2,
        source2: previous.currents[1]! + mutual * v1 + secondary * v2 }] as const;
    }));
    // Gates and sampled switches do not request nonlinear iterations. A purely
    // linear circuit propagates one stage per step; analog devices can request
    // further solves that propagate those outputs within the same timestep.
    const nonlinear = this.nonlinear;
    const junctionOnly = !this.solverCircuit.elements.some(e => e.kind === "opamp" || e.kind === "comparator" || e.kind === "norton");
    const hasFet = this.byKind.has("mosfet") || this.byKind.has("jfet");
    const hasBipolar = this.byKind.has("transistor");
    let solution: Float64Array<ArrayBufferLike> = this.solution.slice(), converged = !nonlinear, iterations = 1;
    if (this.steps === 1) {
      // Saved gate outputs break the symmetric, unstable solution of latches.
      // Seed their connected nodes before the first nonlinear iteration.
      // Source terminals start at zero, including logic inputs. Their values
      // propagate after the first solve, just like independent voltage rails.
      for (const [i, e] of this.solverCircuit.elements.entries()) {
        if (["and", "nand", "or", "nor", "xor", "xnor"].includes(e.kind)) {
          const output = this.nodes[i]!.at(-1)!;
          if (output >= 0) solution[output] = e.params[1]!;
        }
      }
    }
    let sampled = solution;
    let amplifierDamped = false;
    const positiveFeedback = new Set<number>();
    const opampInputs = junctionOnly ? [] : this.amplifierNodes.map(([minus = -1, plus = -1]) =>
      (plus < 0 ? 0 : solution[plus]!) - (minus < 0 ? 0 : solution[minus]!));
    const batteries = new Map<number, { resistance: number; capacitorResistance: number; history: number; voltage: number }>();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "battery") {
      this.work += e.params.length * 4;
      const previous = this.batteries.get(i)!, capacitorResistance = timeStep / (2 * e.params[2]!);
      const resistance = e.params[1]! * capacitorResistance / (e.params[1]! + capacitorResistance);
      batteries.set(i, { resistance, capacitorResistance, history: resistance * (previous.voltage / capacitorResistance + previous.current),
        voltage: batteryVoltage(this.state.elements[i]!.stateOfCharge!, e.params) });
    }
    const startupRails = new Map<number, number>();
    const previousRails = new Set<number>();
    if (this.steps > 1) for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "opamp") {
      const [minus = 0, plus = 0] = this.state.elements[i]!.voltages;
      if (Math.abs(plus - minus) > (e.params[0]! - e.params[1]!) / (2 * e.params[2]!)) previousRails.add(i);
    }
    // A tolerated linear output just outside a rail must leave that unstable
    // root on the next interval. Distinguish it from the saturated segment's
    // small output slope using the previous terminals and both device equations.
    const recoverRails = new Set<number>();
    if (this.steps > 1) for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "opamp") {
      const [minus = 0, plus = 0, output = 0] = this.state.elements[i]!.voltages;
      const midpoint = e.params[0]! / 2 + e.params[1]! / 2;
      const rail = output < e.params[1]! ? e.params[1]! : output > e.params[0]! ? e.params[0]! : undefined;
      if (rail === undefined) continue;
      const linear = midpoint + e.params[2]! * (plus - minus);
      const saturated = rail + 1e-4 * (plus - minus - (rail - midpoint) / e.params[2]!);
      if (Math.abs(output - linear) < Math.abs(output - saturated)) recoverRails.add(i);
    }
    const opampLinear: boolean[] = [];
    const opampReversed = new Set<number>();
    const digital = [...this.digital];
    // Breakdown and extinction sample the completed interval once. A spark
    // cannot ignite early merely because another device needs Newton solves.
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "spark-gap" || e.kind === "diac") {
      const previous = this.state.elements[i]!;
      if (Math.abs(previous.current) < e.params[3]!) digital[i] = 0;
      if (Math.abs(previous.voltage) > e.params[2]!) digital[i] = 1;
    }
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "triac") {
      const previous = this.state.elements[i]!;
      if (Math.abs(previous.current) < e.params[1]!) digital[i] = 0;
      if (Math.abs(previous.currents[2]!) > e.params[0]!) digital[i] = 1;
    }
    const clockHigh = [...this.clockHigh];
    const customLogic = new Map([...this.customLogic].map(([i, state]) => [i, { ...state, previous: [...state.previous], outputs: [...state.outputs], disabled: [...state.disabled] }]));
    const parallelLoads = new Map(this.parallelLoads);
    const gateDelays = new Map(this.gateDelays);
    const time = this.state.time + timeStep;
    const channelVoltages = !hasFet ? [] : this.solverCircuit.elements.map((e, i) => (e.kind === "mosfet" || e.kind === "jfet")
      ? this.nodes[i]!.map((node, pin) => this.steps === 1 && e.kind === "mosfet"
        ? this.resetBias && (e.flags & 32 || e.type === "IGBT") ? 0 : e.params[4 + pin] ?? 0 : node < 0 ? 0 : this.solution[node]!) : []);
    // Imported junction history keeps its serialized sign, including PNP bias.
    // Completed intervals use polarity-normalized junction differences.
    const bipolarVoltages = !hasBipolar ? [] : this.solverCircuit.elements.map((e, i) => e.kind === "transistor"
      ? [1, 2].map(pin => (this.steps === 1 ? 1 : e.params[0]!) * (this.steps === 1 ? e.type === "IGBT" ? 0 : this.resetBias && (e.type === "Optocoupler" || e.type === "IGBT" || e.type === "dar" || e.type === "402") ? 0 : e.params[pin]!
        : (this.solution[this.nodes[i]![0]!] ?? 0) - (this.solution[this.nodes[i]![pin]!] ?? 0))) : []);
    const fmCycles = new Map<number, number>();
    for (const [i, previous] of this.fmPhases) {
      const e = this.solverCircuit.elements[i]!;
      fmCycles.set(i, previous.cycles + (this.state.time - previous.time)
        * (e.params[0]! + e.params[3]! * Math.sin(2 * Math.PI * e.params[1]! * this.state.time)));
    }
    const diacVoltages = !this.byKind.has("diac") ? [] : this.diacNodes.map((nodes, i) => nodes.map((node, branch) => {
      const pin = this.nodes[i]![branch]!;
      return (pin < 0 ? 0 : solution[pin]!) - solution[node]!;
    }));
    const scrResistances = new Map(this.scrResistances);
    const thyristorVoltages = !this.byKind.has("scr") && !this.byKind.has("triac") ? [] : this.thyristorNodes.map((node, i) => {
      const a = this.nodes[i]![0] ?? -1;
      return (a < 0 ? 0 : solution[a]!) - (node < 0 ? 0 : solution[node]!);
    });
    const triacVoltages = thyristorVoltages.map(voltage => [voltage, -voltage]);
    const nortonVoltages = !this.byKind.has("norton") ? [] : this.nodes.map(([a = -1, b = -1]) => [
      a < 0 ? 0 : solution[a]!, b < 0 ? 0 : solution[b]!, b < 0 ? 0 : -solution[b]!
    ]);
    const bodyVoltages = !hasFet ? [] : this.solverCircuit.elements.map((e, i) => {
      if (e.kind !== "mosfet" || !(e.flags & 32)) return [];
      const pins = this.nodes[i]!, body = pins.length === 4 ? 3 : e.flags & 1 ? 2 : 1;
      const at = (pin: number): number => pins[pin]! < 0 ? 0 : solution[pins[pin]!]!;
      return [1, 2].map(pin => (e.flags & 1 ? -1 : 1) * (at(body) - at(pin)));
    });
    const diodeVoltages = !nonlinear ? [] : this.junctionNodes.map(([a = -1, b = -1]) =>
      (a < 0 ? 0 : solution[a]!) - (b < 0 ? 0 : solution[b]!));
    const displayJunctions = !this.byKind.has("segment-display") && !this.byKind.has("led-matrix") ? [] : this.solverCircuit.elements.map((e, i) => {
      const pins = this.nodes[i]!;
      return e.kind === "led-matrix" ? Array.from({ length: e.params[0]! * e.params[1]! }, (_, pixel) =>
        [pins[e.params[0]! + Math.floor(pixel / e.params[0]!)]!, pins[pixel % e.params[0]!]!] as const)
        : e.kind === "segment-display" && e.params[2] === 1 ? pins.slice(0, -1).map(pin => [pin, pins.at(-1)!] as const) : [];
    });
    const displayVoltages = displayJunctions.map(pairs => pairs.map(([a, b]) => (a < 0 ? 0 : solution[a]!) - (b < 0 ? 0 : solution[b]!)));
    const motorTrials = new Map<number, { current: number; angularVelocity: number }>();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "dc-motor") {
      const previous = this.state.elements[i]!;
      motorTrials.set(i, { current: previous.current, angularVelocity: previous.angularVelocity! });
    }
    // Preserve early recovery when the configured budget allows more Newton steps.
    for (let iteration = 0; iteration < (nonlinear ? maxIterations : 1); iteration++) {
    // A tunnel junction loses its operating point at either hysteresis knee.
    // Newton can cycle there indefinitely. Try the farther conducting branch
    // within the existing budget, then solve the unchanged circuit equations.
    if (iteration > 0 && iteration === Math.floor(Math.min(100, this.limits.maxIterations) / 2)) {
      for (const [i, e] of this.solverCircuit.elements.entries()) if (e.type === "175") {
        const [a = -1, b = -1] = this.junctionNodes[i]!;
        const target = this.state.elements[i]!.voltage < .525 / 2 ? .525 : 0;
        if (b >= 0) solution[b] = (a < 0 ? 0 : solution[a]!) - target;
        else if (a >= 0) solution[a] = target;
        diodeVoltages[i] = target;
      }
    }
    const recoverBipolar = !hasFet && iteration >= Math.floor(maxIterations / 2)
      && bipolarVoltages.some(voltages => voltages.length > 0);
    // At a hysteresis knee the previous operating point can trap Newton's
    // method. Reserve half the actual attempt budget for that recovery, rather
    // than interrupting saved-bias startup that still settles after 50 solves.
    // The new guess must still solve the original circuit equations.
    if (!hasFet && iteration > 0 && iteration === Math.floor(maxIterations / 2)) {
      for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "transistor") {
        const [base = -1, , emitter = -1] = this.nodes[i]!, previous = this.state.elements[i]!.voltages;
        // Before the first completed step, the junction bias comes from the
        // imported record; the public terminal snapshot still contains zeros.
        const conducting = e.params[0]! * (this.steps === 1 ? e.params[2]! : previous[0]! - previous[2]!) > .6;
        if (base >= 0) solution[base] = (emitter < 0 ? 0 : solution[emitter]!) + (conducting ? 0 : e.params[0]! * .7);
      }
    }
    // A coupled winding can drive a transistor straight into saturation.
    // If changing only the base bias still stalls, seed both junctions there.
    if (!hasFet && iteration === Math.floor(maxIterations * .75)) {
      for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "transistor") {
        const [base = -1, collector = -1, emitter = -1] = this.nodes[i]!;
        const reference = emitter < 0 ? 0 : solution[emitter]!;
        if (base >= 0) solution[base] = reference + e.params[0]! * .7;
        if (collector >= 0) solution[collector] = reference + e.params[0]! * .02;
        bipolarVoltages[i] = this.nodes[i]!.slice(1).map(node =>
          e.params[0]! * ((base < 0 ? 0 : solution[base]!) - (node < 0 ? 0 : solution[node]!)));
      }
    }
    this.work += Math.max(1, this.size ** 2) + this.solverCircuit.elements.length * 8 + this.scopeHistory.workPerStep;
    if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
    // Elimination swaps entire rows. Clear every row before stamping the next system.
    const matrix = this.matrix ??= Array.from({ length: this.size }, () => new Float64Array(this.size));
    for (const row of matrix) row.fill(0);
    const rhs = new Float64Array(this.size);
    const add = (row: number, col: number, value: number): void => {
      if (!Number.isFinite(value)) throw new Error("circuit numerical overflow");
      if (row >= 0 && col >= 0) matrix[row]![col] = matrix[row]![col]! + value;
    };
    const conductance = (a: number, b: number, value: number): void => {
      add(a, a, value); add(b, b, value); add(a, b, -value); add(b, a, -value);
    };
    const current = (a: number, b: number, value: number): void => {
      if (!Number.isFinite(value)) throw new Error("circuit numerical overflow");
      if (a >= 0) rhs[a] = rhs[a]! - value;
      if (b >= 0) rhs[b] = rhs[b]! + value;
    };
    const voltageSource = (positive: number, negative: number, k: number, value: number): void => {
      add(positive, k, 1); add(negative, k, -1); add(k, positive, 1); add(k, negative, -1); rhs[k] = value;
    };
    const at = (node: number): number => node < 0 ? 0 : solution[node]!;
    for (const node of this.weakGroundNodes) conductance(node, -1, 1e-8);
    let channelLimited = false, opampTransition = false, junctionLimited = false;
    for (const [i, e] of this.solverCircuit.elements.entries()) {
      const [a = -1, b = -1, output = -1] = this.nodes[i]!, previous = this.state.elements[i]!;
      if (e.kind === "dc-motor") {
        const inductive = e.params[0]! / timeStep, g = 1 / (inductive + e.params[1]!);
        conductance(a, b, g);
        current(a, b, (previous.current * inductive - e.params[3]! * motorTrials.get(i)!.angularVelocity) * g);
      } else if (e.kind === "relay-coil") {
        const inductive = e.params[0]! / timeStep, g = 1 / (inductive + e.params[3]!);
        conductance(a, b, g); current(a, b, previous.current * inductive * g);
      } else if (e.kind === "relay-contact") conductance(a, b, 1 / e.params[relayContacts.get(i) ? 0 : 1]!);
      else if (e.kind === "battery") {
        const battery = batteries.get(i)!, k = this.sourceIndices[i]!;
        voltageSource(a, b, k, battery.history - battery.voltage);
        add(k, k, -e.params[0]! - battery.resistance);
      } else if (e.expression !== undefined || e.kind === "photocurrent") {
        const count = e.params[0]!, pins = this.nodes[i]!;
        const positive = count ? pins[count]! : b, negative = count ? pins[count + 1]! : a;
        const value = this.expressionValue(i, solution, timeStep);
        if (e.expression !== undefined) this.expressionGuesses.set(i, value.inputs);
        if (e.kind === "photocurrent") voltageSource(a, b, this.sourceIndices[i]!, 0);
        const intercept = value.value - [...value.gradient].reduce((sum, [node, g]) => sum + g * solution[node]!, 0);
        if (e.kind === "controlled-voltage") {
          const k = this.sourceIndices[i]!;
          voltageSource(positive, negative, k, intercept);
          for (const [node, g] of value.gradient) add(k, node, -g);
        } else {
          current(negative, positive, intercept);
          for (const [node, g] of value.gradient) { add(negative, node, g); add(positive, node, -g); }
        }
      }
      else if (e.kind === "logic-output" && e.flags & 4) conductance(a, -1, 1e-6);
      else if (e.kind === "resistor" || e.kind === "probe" && e.params[0]! > 0) conductance(a, b, 1 / e.params[0]!);
      else if (e.kind === "fuse") conductance(a, b, 1 / fuses.get(i)!.resistance);
      else if (e.kind === "lamp") conductance(a, b, 1 / lamps.get(i)!.resistance);
      else if (e.kind === "spark-gap") conductance(a, b, 1 / e.params[digital[i] ? 0 : 1]!);
      else if (e.kind === "memristor") conductance(a, b, 1 / memristors.get(i)!.resistance);
      else if (e.kind === "potentiometer") {
        conductance(a, output, 1 / (e.params[0]! * e.params[1]!));
        conductance(b, output, 1 / (e.params[0]! * (1 - e.params[1]!)));
      } else if (e.kind === "gyrator") {
        const pins = this.nodes[i]!, g = 1 / e.params[0]!;
        add(pins[0]!, pins[1]!, g); add(pins[0]!, pins[3]!, -g);
        add(pins[2]!, pins[1]!, -g); add(pins[2]!, pins[3]!, g);
        add(pins[1]!, pins[0]!, -g); add(pins[1]!, pins[2]!, g);
        add(pins[3]!, pins[0]!, g); add(pins[3]!, pins[2]!, -g);
      } else if (e.kind === "analog-switch") {
        const pins = this.nodes[i]!;
        // Saved gate outputs seed feedback gates, but have not reached a
        // switch's control terminal before the first electrical solve.
        const control = this.steps === 1 && iteration === 0 ? 0 : at(pins.at(-1)!);
        const closed = (control >= e.params[2]!) !== !!(e.flags & 1);
        digital[i] = closed ? 1 : 0;
        conductance(a, b, 1 / e.params[closed ? 0 : 1]!);
        if (e.type === "160") conductance(a, pins[2]!, 1 / e.params[closed ? 1 : 0]!);
      }
      else if (e.kind === "relay") {
        const relay = relays.get(i)!, pins = this.nodes[i]!;
        conductance(pins.at(-2)!, pins.at(-1)!, relay.conductance);
        current(pins.at(-2)!, pins.at(-1)!, relay.source);
        for (let pole = 0; pole < e.params[0]!; pole++) for (let contact = 0; contact < 2; contact++) {
          const common = pins[3 * pole]!, post = pins[3 * pole + 1 + contact]!;
          if (relay.contact === contact || relay.contact === 2 || !(e.flags & 16))
            conductance(common, post, 1 / e.params[relay.contact === contact ? 3 : 4]!);
          if (e.flags & 16) conductance(post, -1, 1 / e.params[4]!);
        }
      }
      else if (e.kind === "crystal") {
        const c = crystals.get(i)!;
        conductance(a, b, c.parallelConductance + c.seriesConductance);
        current(a, b, c.parallelSource + c.seriesSource);
      }
      else if (e.kind === "capacitor") {
        const trapezoidal = !(e.flags & 2), series = this.capacitorResistance[i]!;
        const resistance = timeStep / ((trapezoidal ? 2 : 1) * e.params[0]!);
        const g = 1 / (resistance + series);
        const internal = previous.voltage - series * previous.current;
        conductance(a, b, g); current(a, b, -g * (internal + (trapezoidal ? resistance * previous.current : 0)));
      } else if (e.kind === "inductor") {
        const trapezoidal = !(e.flags & 2);
        // Saturation uses the previous completed current, fixed during Newton iterations.
        const inductance = e.params[0]! / (e.params[3]! > 0 ? 1 + (previous.current / e.params[3]!) ** 2 : 1);
        const g = timeStep / ((trapezoidal ? 2 : 1) * inductance);
        conductance(a, b, g); current(a, b, previous.current + (trapezoidal ? g * previous.voltage : 0));
      } else if (e.kind === "transmission-line") {
        const line = this.transmissionLines.get(i)!, pins = this.nodes[i]!;
        for (let port = 0; port < 2; port++) {
          conductance(pins[port + 2]!, pins[port]!, 1 / e.params[1]!);
          current(pins[port]!, pins[port + 2]!, line.incoming[port]! / e.params[1]!);
        }
      } else if (e.kind === "three-phase-motor") {
        const motor = threePhaseMotors.get(i)!, pins = this.nodes[i]!;
        for (let winding = 0; winding < 3; winding++) {
          const a = pins[2 * winding]!, b = pins[2 * winding + 1]!;
          current(a, b, motor.sources[winding]!);
          for (let port = 0; port < 3; port++) {
            const c = pins[2 * port]!, d = pins[2 * port + 1]!;
            const g = motor.common + (winding === port ? motor.conductance : 0);
            add(a, c, g); add(a, d, -g); add(b, c, -g); add(b, d, g);
          }
        }
      } else if (e.kind === "tapped-transformer") {
        const t = tappedTransformers.get(i)!, pins = this.nodes[i]!;
        tappedWindings.forEach(([a, b], winding) => {
          current(pins[a]!, pins[b]!, t.sources[winding]!);
          tappedWindings.forEach(([c, d], port) => {
            const g = t.conductances[winding]![port]!;
            add(pins[a]!, pins[c]!, g); add(pins[a]!, pins[d]!, -g);
            add(pins[b]!, pins[c]!, -g); add(pins[b]!, pins[d]!, g);
          });
        });
      } else if (e.kind === "transformer") {
        const t = transformers.get(i)!, pins = this.nodes[i]!;
        conductance(pins[0]!, pins[2]!, t.primary); conductance(pins[1]!, pins[3]!, t.secondary);
        for (const [p, sign1] of [[0, 1], [2, -1]]) for (const [q, sign2] of [[1, 1], [3, -1]]) {
          add(pins[p!]!, pins[q!]!, t.mutual * sign1! * sign2!);
          add(pins[q!]!, pins[p!]!, t.mutual * sign1! * sign2!);
        }
        current(pins[0]!, pins[2]!, t.source1); current(pins[1]!, pins[3]!, t.source2);
      } else if (e.kind === "current") current(a, b, this.initialCurrents[i]!);
      else if (e.kind === "voltage" || e.kind === "rail" || e.kind === "sweep" || e.kind === "am-source" || e.kind === "fm-source") {
        const k = this.sourceIndices[i]!;
        // Falstad two-terminal sources raise potential from start to end.
        const positive = e.kind === "voltage" ? b : a, negative = e.kind === "voltage" ? a : b;
        // Waveforms, like sweeps, sample the start of this integration interval.
        const antenna = e.type !== "A" || !e.params[0] ? 0 : 3 * (Math.sin(this.antennaPhases.get(i)!)
          + Math.sin(2 * Math.PI * 3000 * this.state.time) * (1.3 + Math.sin(2 * Math.PI * 12 * this.state.time))
          + Math.sin(2 * Math.PI * 2710 * this.state.time) * (1.3 + Math.sin(2 * Math.PI * 13 * this.state.time))
          + Math.sin(2 * Math.PI * 2433 * this.state.time) * (1.3 + Math.sin(2 * Math.PI * 14 * this.state.time)));
        voltageSource(positive, negative, k, e.type === "A" ? antenna : e.kind === "fm-source" ? e.params[2]! * Math.sin(2 * Math.PI * fmCycles.get(i)!) : e.kind === "am-source"
          ? e.params[2]! / 2 * (1 + Math.sin(2 * Math.PI * e.params[1]! * this.state.time)) * Math.sin(2 * Math.PI * e.params[0]! * this.state.time)
          : e.kind === "sweep" ? e.params[2]! * Math.sin(this.sweeps.get(i)!.phase) : this.noise.get(i) ?? waveform(e.params, this.state.time));
        if (e.kind !== "sweep") add(k, k, -(e.params[6] ?? 0));
      } else if (e.kind === "wattmeter") {
        conductance(a, b, 1e-8);
        voltageSource(output, this.nodes[i]![3]!, this.sourceIndices[i]!, 0);
      } else if (e.kind === "ammeter") {
        voltageSource(a, b, this.sourceIndices[i]!, 0);
      } else if (e.kind === "diac") {
        // Two opposed PN junctions each retain their own series resistance.
        // Combining them behind one resistor changes the measured off leakage.
        for (const [branch, node] of this.diacNodes[i]!.entries()) {
          const anode = branch ? b : a, cathode = branch ? a : b;
          conductance(node, cathode, 1 / e.params[digital[i] ? 0 : 1]!);
          let voltage = at(anode) - at(node);
          const thermal = .05173, saturation = 1 / Math.expm1(.805904783 / thermal), previous = diacVoltages[i]![branch]!;
          const critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
          if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
            junctionLimited = true;
            const ratio = 1 + (voltage - previous) / thermal;
            voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(voltage / thermal);
          }
          diacVoltages[i]![branch] = voltage;
          const exponential = Math.exp(Math.min(80, voltage / thermal));
          const g = saturation * exponential / thermal + .01 * saturation;
          conductance(anode, node, g); current(anode, node, saturation * (exponential - 1) - g * voltage);
        }
      } else if (e.kind === "triac") {
        const node = this.thyristorNodes[i]!;
        conductance(node, b, 1 / (digital[i] ? .01 : 1e6));
        conductance(output, b, 1 / e.params[2]!);
        for (const [branch, polarity] of [1, -1].entries()) {
          let voltage = polarity * (at(a) - at(node));
          const thermal = .05173, saturation = 1 / Math.expm1(.805904783 / thermal), previous = triacVoltages[i]![branch]!;
          const critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
          if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
            junctionLimited = true;
            const ratio = 1 + (voltage - previous) / thermal;
            voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(voltage / thermal);
          }
          triacVoltages[i]![branch] = voltage;
          const exponential = Math.exp(Math.min(80, voltage / thermal));
          const g = saturation * exponential / thermal + .01 * saturation;
          conductance(a, node, g); current(a, node, polarity * (saturation * (exponential - 1) - g * voltage));
        }
      } else if (e.kind === "scr") {
        // The measured legacy device has a PN junction, a latching anode
        // resistor, and an independent gate-cathode resistor.
        const node = this.thyristorNodes[i]!;
        const ia = (at(node) - at(b)) / scrResistances.get(i)!;
        const ig = (at(output) - at(b)) / e.params[2]!;
        const resistance = ia / e.params[1]! + ig / e.params[0]! > 1 ? .0105 : 1e6;
        scrResistances.set(i, resistance);
        conductance(node, b, 1 / resistance);
        conductance(output, b, 1 / e.params[2]!);
        let voltage = at(a) - at(node);
        const thermal = .05173, saturation = 1 / Math.expm1(.805904783 / thermal), previous = thyristorVoltages[i]!;
        const critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
        if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
          junctionLimited = true;
          const ratio = 1 + (voltage - previous) / thermal;
          voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(voltage / thermal);
        }
        thyristorVoltages[i] = voltage;
        const exponential = Math.exp(Math.min(80, voltage / thermal));
        const g = saturation * exponential / thermal + .01 * saturation;
        conductance(a, node, g); current(a, node, saturation * (exponential - 1) - g * voltage);
      } else if (e.kind === "diode" || e.kind === "led") {
        const [a = -1, b = -1] = this.junctionNodes[i]!, series = this.junctionNodes[i] !== this.nodes[i];
        const capacitor = varactors.get(i);
        if (capacitor) { conductance(a, b, capacitor.conductance); current(a, b, capacitor.source); }
        let voltage = at(a) - at(b);
        if (series) conductance(a, this.nodes[i]![0]!, 1 / e.params[6]!);
        if (e.type === "175") {
          const previous = diodeVoltages[i]!;
          const limited = Math.max(previous - 1, Math.min(previous + 1, voltage));
          if (limited !== voltage) junctionLimited = true;
          voltage = limited; diodeVoltages[i] = voltage;
        }
        else {
          // Standard PN-junction limiting bounds an exponential Newton jump.
          // Keep the resistor and junction as separate branches: collapsing
          // their DC curve changes the sampled transient linearization.
          const reverse = e.type === "z" && voltage < 0;
          const thermal = reverse ? .025865 : e.params[4] ?? 2 * .025865;
          const saturation = e.params[5] ?? 1 / Math.expm1(e.params[0]! / (e.params[4] ?? 2 * .025865));
          // Express breakdown as a reversed PN junction with the same
          // saturation current. Public startup probes identify its 300 K slope.
          const offset = reverse ? e.params[1]! + thermal * Math.log(saturation / (.005 - saturation)) : 0;
          const previous = reverse ? -diodeVoltages[i]! - offset : diodeVoltages[i]!;
          if (reverse) voltage = -voltage - offset;
          const critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
          if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
            junctionLimited = true;
            const ratio = 1 + (voltage - previous) / thermal;
            voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical
              : thermal * Math.log(voltage / thermal);
          }
          if (reverse) voltage = -voltage - offset;
          diodeVoltages[i] = voltage;
        }
        const model = junction(voltage, e, series ? 0 : e.params[6] ?? 0);
        // Measured transient probes identify this tangent regularization;
        // it does not add leakage to the physical junction current.
        if (e.type !== "175") model.conductance += .01 * (e.params[5] ?? 1 / Math.expm1(e.params[0]! / (2 * .025865)));
        conductance(a, b, model.conductance);
        current(a, b, model.current - model.conductance * voltage);
      } else if (e.kind === "transistor" || e.kind === "mosfet" || e.kind === "jfet" || e.kind === "triode") {
        const pins = this.nodes[i]!, voltages = pins.map(at);
        // Imported channel bias belongs to the device, not the connected gate.
        // Seeding the shared node would change neighboring logic's first sample.
        if (e.kind === "mosfet" && this.steps === 1 && iteration === 0)
          for (let pin = 0; pin < 3; pin++) voltages[pin] = this.resetBias && (e.flags & 32 || e.type === "IGBT") ? 0 : e.params[4 + pin] ?? 0;
        if (e.kind === "transistor" && this.steps === 1 && iteration === 0) {
          voltages[1] = voltages[0]! - (this.resetBias && (e.type === "Optocoupler" || e.type === "IGBT" || e.type === "dar" || e.type === "402") ? 0 : e.params[1]!);
          voltages[2] = voltages[0]! - (this.resetBias && (e.type === "Optocoupler" || e.type === "IGBT" || e.type === "dar" || e.type === "402") ? 0 : e.params[2]!);
        }
        // Limit each PN junction at its measured thermal slope, preserving
        // independent supply voltages and the saved first-step bias.
        if (e.kind === "transistor") for (let pin = 1; pin < 3; pin++) {
          const previous = bipolarVoltages[i]![pin - 1]!, proposed = e.params[0]! * (voltages[0]! - voltages[pin]!);
          const thermal = .025865, critical = thermal * Math.log(thermal / (Math.SQRT2 * (e.params[4] ?? 1e-13)));
          let limited = proposed;
          // A stalled mixed circuit still needs bounded recovery increments.
          if (recoverBipolar) limited = Math.min(proposed, Math.max(.5, previous + .1));
          else if (proposed > critical && Math.abs(proposed - previous) > 2 * thermal) {
            const ratio = 1 + (proposed - previous) / thermal;
            limited = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(proposed / thermal);
          }
          junctionLimited ||= limited !== proposed;
          bipolarVoltages[i]![pin - 1] = limited;
          voltages[pin] = voltages[0]! - e.params[0]! * limited;
        }
        // Approach source/drain bias gradually while the gate follows its
        // driving signal. This avoids jumping onto an unstable latch solution.
        if (e.kind === "mosfet" || e.kind === "jfet") {
          channelVoltages[i]![0] = voltages[0]!;
          for (let pin = 1; pin < 3; pin++) {
            const previous = channelVoltages[i]![pin]!;
            const bound = .5;
            channelLimited ||= Math.abs(voltages[pin]! - previous) > bound;
            voltages[pin] = previous + Math.max(-bound, Math.min(bound, voltages[pin]! - previous));
            channelVoltages[i]![pin] = voltages[pin]!;
          }
        }
        // The measured off-grid shunt affects loaded voltage, but is not part
        // of the triode's reported grid current.
        if (e.kind === "triode" && voltages[1]! - voltages[2]! <= .01) conductance(pins[1]!, pins[2]!, 1e-8);
        // Use junction differences directly. Subtracting a large reverse base
        // voltage again loses precision in the limited forward junction.
        if (e.kind === "transistor") {
          voltages[0] = 0;
          for (let pin = 1; pin < 3; pin++) voltages[pin] = -e.params[0]! * bipolarVoltages[i]![pin - 1]!;
        }
        const model = e.kind === "triode" ? triode(voltages, e.params) : e.kind === "transistor" ? bipolar(voltages, e.params)
          : fieldEffect(voltages, e.kind === "mosfet" && e.flags & 32 ? { ...e, flags: e.flags & ~32 } : e);
        if (e.kind === "transistor" && e.type === "IGBT" && e.params[10]) {
          const polarity = e.params[0]!, be = polarity * (voltages[0]! - voltages[2]!);
          const scale = e.params[10]! * e.params[4]! / e.params[3]!, exponential = Math.exp(Math.min(80, be / .025865));
          const charge = scale * Math.max(0, exponential - 1);
          // Imported tail charge uses the first limited junction bias. Reset
          // starts that junction at zero, independently of saved channel bias.
          if (this.steps === 1 && iteration === 0) this.tailCharges.set(i, { charge, current: 0 });
          const previous = this.tailCharges.get(i)!;
          // Small bias perturbations measure the exponential derivative only
          // in forward bias; the zero/reverse-bias tangent is zero.
          const g = be > 0 ? 2 / timeStep * scale * exponential / .025865 : 0;
          const amperes = 2 / timeStep * (charge - previous.charge) - previous.current;
          conductance(pins[0]!, pins[2]!, g);
          current(pins[0]!, pins[2]!, polarity * (amperes - g * be));
          this.work += 16;
        }
        // Body junctions sample the solved terminals independently of the
        // channel's limited source/drain bias, including on import and Reset.
        if (e.kind === "mosfet" && e.flags & 32) {
          const body = pins.length === 4 ? 3 : e.flags & 1 ? 2 : 1, polarity = e.flags & 1 ? -1 : 1;
          const thermal = 2 * .025865, saturation = 1 / Math.expm1(.805904783 / thermal);
          const critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
          for (const pin of [1, 2]) {
            if (pin === body) continue;
            const a = pins[body]!, b = pins[pin]!, previous = bodyVoltages[i]![pin - 1]!;
            let voltage = polarity * (at(a) - at(b));
            if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
              junctionLimited = true;
              const ratio = 1 + (voltage - previous) / thermal;
              voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(voltage / thermal);
            }
            bodyVoltages[i]![pin - 1] = voltage;
            const exponential = Math.exp(Math.min(80, voltage / thermal));
            const g = saturation * exponential / thermal + .01 * saturation;
            conductance(a, b, g);
            current(a, b, polarity * (saturation * (exponential - 1) - g * voltage));
          }
        }
        for (let row = 0; row < pins.length; row++) {
          let offset = model.currents[row]!;
          for (let column = 0; column < pins.length; column++) {
            const g = model.conductances[row]![column]!;
            add(pins[row]!, pins[column]!, g); offset -= g * voltages[column]!;
          }
          current(pins[row]!, -1, offset);
        }
        if (e.kind === "mosfet") for (let pin = 1; pin < 3; pin++) {
          // Measured gate capacitances use backward Euler and start uncharged,
          // independently of the imported channel's saved Newton bias.
          const g = (e.params[pin + 6] ?? 0) / timeStep, previous = this.state.elements[i]!.voltages;
          conductance(pins[0]!, pins[pin]!, g);
          current(pins[0]!, pins[pin]!, -g * (previous[0]! - previous[pin]!));
        }
      } else if (e.kind === "phase-comparator") {
        const k = this.sourceIndices[i]!;
        // Two rising-edge latches drive high/low until the opposite input
        // arrives. Simultaneous set resets both, disconnecting the output.
        // Bits 2/3 retain sampled input levels independently of the latches.
        if (iteration === 0) {
          const first = at(a) > 2.5, second = at(b) > 2.5;
          let latch = digital[i]! & 3;
          if (first && !(digital[i]! & 4)) latch |= 1;
          if (second && !(digital[i]! & 8)) latch |= 2;
          digital[i] = (latch === 3 ? 0 : latch) | (first ? 4 : 0) | (second ? 8 : 0);
        }
        const drive = digital[i]! & 3;
        if (drive) voltageSource(output, -1, k, drive === 1 ? 5 : 0);
        else add(k, k, 1); // No output branch; the unused source current is zero.
      } else if (e.kind === "vco") {
        const pins = this.nodes[i]!, k = this.sourceIndices[i]!;
        // The latch samples the preceding step, while the timing current
        // follows both external resistor currents in this matrix solve.
        if (iteration === 0) {
          const capacitorVoltage = previous.voltages[3]! - previous.voltages[2]!;
          if (capacitorVoltage > 4.5) digital[i] = 1;
          else if (capacitorVoltage < .5) digital[i] = 0;
        }
        voltageSource(pins[1]!, -1, k, digital[i] ? 5 : 0);
        voltageSource(pins[4]!, pins[0]!, k + 1, 0);
        voltageSource(pins[5]!, -1, k + 2, 5);
        const direction = digital[i] ? -1 : 1;
        for (const source of [k + 1, k + 2]) {
          add(pins[2]!, source, -direction); add(pins[3]!, source, direction);
        }
        conductance(pins[2]!, pins[3]!, 1e-6);
      } else if (e.kind === "current-conveyor") {
        const k = this.sourceIndices[i]!;
        voltageSource(a, -1, k, 0); add(k, b, -1);
        add(this.nodes[i]![2]!, k, e.params[0]!);
      } else if (e.kind === "opamp" || e.kind === "comparator" || e.kind === "norton") {
        if (e.kind === "norton") {
          const [plus = -1, minus = -1] = this.nodes[i]!;
          // The plus diode is mirrored into the minus input. Reuse its full
          // Newton tangent so coupled startup follows the same current law.
          for (const [branch, value] of [at(plus), at(minus), -at(minus)].entries()) {
            let voltage = value;
            const thermal = .05173, saturation = 1 / Math.expm1(.805904783 / thermal);
            const previous = nortonVoltages[i]![branch]!;
            const critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
            if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
              junctionLimited = true;
              const ratio = 1 + (voltage - previous) / thermal;
              voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(voltage / thermal);
            }
            nortonVoltages[i]![branch] = voltage;
            const exponential = Math.exp(Math.min(80, voltage / thermal));
            const g = saturation * exponential / thermal + .01 * saturation;
            const intercept = saturation * (exponential - 1) - g * voltage;
            if (!branch) {
              conductance(plus, -1, g); current(plus, -1, intercept);
              add(minus, plus, g); current(minus, -1, intercept);
            } else {
              conductance(minus, -1, g); current(minus, -1, branch === 1 ? intercept : -intercept);
            }
          }
        }
        const [a = -1, b = -1, output = -1] = this.amplifierNodes[i]!;
        if (e.kind === "comparator") {
          digital[i] = at(output) >= 2.5 ? 1 : 0;
          conductance(this.nodes[i]![2]!, -1, (digital[i] ? .05 : 0) + 1e-10);
        }
        // Saved input bias chooses the initial rail in positive-feedback loops.
        const difference = this.steps === 1 && iteration === 0 ? (this.resetBias && e.kind === "opamp" ? 0 : e.params[3]!)
          : (b < 0 ? 0 : solution[b]!) - (a < 0 ? 0 : solution[a]!);
        const midpoint = e.params[0]! / 2 + e.params[1]! / 2;
        const value = midpoint + e.params[2]! * difference, k = this.sourceIndices[i]!;
        // Settle a large rail reversal with one additional solve. Repeated live
        // probes vary in how far dependent gates propagate; choose a stable,
        // deterministic path without an unbounded open-loop intermediate.
        const reversal = (e.kind === "comparator" || positiveFeedback.has(i)) && !opampReversed.has(i) && difference * opampInputs[i]! < 0 && Math.abs(difference - opampInputs[i]!) > .1;
        let rail = startupRails.get(i) ?? (value > e.params[0]! ? e.params[0]! : value < e.params[1]! ? e.params[1]! : undefined);
        // Norton and stable-feedback amplifier probes revisit the linear
        // segment on sign reversals. Feedback recovery keeps its selected rail.
        if ((e.kind === "norton" || e.kind === "opamp" && !positiveFeedback.has(i)) && !startupRails.has(i) && rail !== undefined && difference * opampInputs[i]! < 0) {
          this.work += 8;
          if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
          this.amplifierRandom = (Math.imul(this.amplifierRandom, 1664525) + 1013904223) >>> 0;
          if (Math.floor(this.amplifierRandom / 4294967296 * 2147483647) % 4 !== 1) rail = undefined;
        }
        if (reversal) { opampReversed.add(i); opampTransition = true; }
        opampInputs[i] = difference;
        opampLinear[i] = rail === undefined;
        // Falstad's rail segments retain a small, continuous incremental gain.
        const gain = rail === undefined ? e.params[2]! : 1e-4;
        voltageSource(output, -1, k, rail === undefined ? midpoint : rail - gain * (rail - midpoint) / e.params[2]!);
        add(k, a, gain); add(k, b, -gain);
      } else if (e.kind === "bus-input") {
        for (const [bit, node] of this.nodes[i]!.entries()) voltageSource(node, -1, this.sourceIndices[i]! + bit, Math.floor(e.params[1]! / 2 ** bit) % 2 ? 5 : 0);
      } else if (e.kind === "logic-input") voltageSource(a, -1, this.sourceIndices[i]!, e.params[2]! + e.params[0]! * (e.params[1]! - e.params[2]!) / (e.flags & 1 ? 2 : 1));
      else if (e.kind === "schmitt") {
        const input = a < 0 ? 0 : sampled[a]!;
        if (input > e.params[2]!) digital[i] = 1;
        else if (input < e.params[1]!) digital[i] = 0;
        const high = Boolean(digital[i]) !== (e.type === "183"), change = e.params[0]! * timeStep * 1e9;
        const target = high ? e.params[3]! : e.params[4]!;
        voltageSource(b, -1, this.sourceIndices[i]!, Math.max(previous.voltage - change, Math.min(previous.voltage + change, target)));
      }
      else if (["inverter", "and", "nand", "or", "nor", "xor", "xnor"].includes(e.kind)) {
        const pins = this.nodes[i]!, high = e.kind === "inverter" ? e.params[1]! : e.params[2]!;
        const inputs = pins.slice(0, -1).map(node => (node < 0 || e.kind === "inverter" && this.steps === 1 && iteration === 0 ? 0 : sampled[node]!) > high / 2);
        let on = false;
        if (e.kind === "inverter") on = !inputs[0];
        if (e.kind === "and" || e.kind === "nand") on = inputs.every(Boolean) !== (e.kind === "nand");
        if (e.kind === "or" || e.kind === "nor") on = inputs.some(Boolean) !== (e.kind === "nor");
        if (e.kind === "xor" || e.kind === "xnor") on = (inputs.filter(Boolean).length % 2 === 1) !== (e.kind === "xnor");
        let target = this.steps === 1 && iteration === 0 && e.kind !== "inverter"
          ? e.params[1]! > high / 2 ? high : 0 : on ? high : 0;
        if (e.kind === "inverter") {
          const change = e.params[0]! * timeStep * 1e9;
          target = Math.max(previous.voltage - change, Math.min(previous.voltage + change, target));
        } else if (e.params[3]) {
          const saved = e.params[1]! > high / 2 ? high : 0;
          const pending = gateDelays.get(i) ?? { target: saved, deadline: 0, output: saved };
          const deadline = target === pending.target ? pending.deadline : time + e.params[3];
          const output = time >= deadline ? target : pending.output;
          gateDelays.set(i, { target, deadline, output });
          target = output;
        }
        voltageSource(pins.at(-1)!, -1, this.sourceIndices[i]!, target);
      } else if (e.kind === "sram") {
        const pins = this.nodes[i]!, addressBits = e.params[0]!, dataBits = e.params[1]!;
        const sample = (pin: number): number => this.steps === 1 && iteration === 0 || pins[pin]! < 0 ? 0 : sampled[pins[pin]!]!;
        const address = pins.slice(2, addressBits + 2).reduce((value, _, bit) => 2 * value + (sample(bit + 2) > 2.5 ? 1 : 0), 0) | 0;
        const enabled = sample(1) < 2.5 && (Boolean(e.flags & 8) || sample(0) >= 2.5);
        const value = this.steps === 1 && iteration === 0 ? 0 : this.memoryWords.get(i)!.get(address) ?? 0;
        digital[i] = enabled ? value : -1;
        for (let bit = 0; bit < dataBits; bit++) {
          const node = pins[addressBits + 2 + bit]!, target = enabled && Math.floor(value / 2 ** (dataBits - 1 - bit)) % 2 ? 5 : 0;
          conductance(node, -1, enabled ? 1 : 1e-8); current(node, -1, -target);
        }
      } else if (e.kind === "rom") {
        const pins = this.nodes[i]!, addressBits = e.params[0]!, dataBits = e.params[1]!;
        const sample = (pin: number): number => this.steps === 1 && iteration === 0 || pins[pin]! < 0 ? 0 : sampled[pins[pin]!]!;
        const address = pins.slice(1, addressBits + 1).reduce((value, _, bit) => 2 * value + (sample(bit + 1) > 2.5 ? 1 : 0), 0) | 0;
        const enabled = sample(0) < 2.5, value = this.memoryWords.get(i)!.get(address) ?? 0;
        digital[i] = enabled ? value : -1;
        for (let bit = 0; bit < dataBits; bit++) {
          const node = pins[addressBits + 1 + bit]!;
          const target = enabled && Math.floor(value / 2 ** (dataBits - 1 - bit)) % 2 ? 5 : 0;
          conductance(node, -1, enabled ? 1 : 1e-8);
          current(node, -1, -target);
        }
      } else if (e.kind === "adc" || e.kind === "dac") {
        const bits = e.params[0]!, pins = this.nodes[i]!, maximum = 2 ** bits - 1;
        const sample = (pin: number): number => this.steps === 1 && iteration === 0 || pins[pin]! < 0 ? 0 : sampled[pins[pin]!]!;
        if (e.kind === "dac") {
          const value = pins.slice(0, bits).reduce((value, _, bit) => value + (sample(bit) > 2.5 ? 2 ** bit : 0), 0);
          voltageSource(pins[bits]!, -1, this.sourceIndices[i]!, value * sample(bits + 1) / maximum);
        } else {
          // ADCs sample the completed interval, even when analog devices iterate.
          const input = pins[bits]! < 0 ? 0 : this.solution[pins[bits]!]!;
          const reference = pins[bits + 1]! < 0 ? 0 : this.solution[pins[bits + 1]!]!;
          const scaled = Math.floor(input * maximum / reference);
          const value = Number.isNaN(scaled) ? 0 : Math.max(0, Math.min(maximum, scaled));
          for (let bit = 0; bit < bits; bit++) voltageSource(pins[bit]!, -1, this.sourceIndices[i]! + bit, Math.floor(value / 2 ** bit) % 2 ? 5 : 0);
        }
      } else if (e.kind === "multiplexer" || e.kind === "demultiplexer") {
        const pins = this.nodes[i]!, count = 2 ** e.params[0]!, mux = e.kind === "multiplexer";
        const bus = mux && e.params[1] === 2, lanes = bus ? e.params[2]! : 1;
        // Digital channels sample once per interval, even when analog loads iterate.
        const high = (pin: number): boolean => pins[pin]! >= 0 && this.solution[pins[pin]!]! > 2.5;
        const selected = pins.slice(count * lanes, -lanes).reduce((value, _, bit) => value + (high(count * lanes + bit) ? 2 ** bit : 0), 0);
        for (let pin = 0; pin < (mux ? lanes : count); pin++) {
          const input = high(mux ? selected * lanes + pin : pins.length - 1);
          const on = this.steps === 1 ? false : mux || pin === selected ? input : Boolean(e.flags & 16);
          voltageSource(pins[mux ? pins.length - lanes + pin : pin]!, -1, this.sourceIndices[i]! + pin, on ? 5 : 0);
        }
      } else if (e.kind === "adder") {
        const pins = this.nodes[i]!, bits = e.params[0]!, half = e.type === "HalfAdder";
        // Adders sample the completed interval, independently of analog iterations.
        const high = (pin: number): number => pins[pin]! >= 0 && this.solution[pins[pin]!]! > 2.5 ? 1 : 0;
        const value = half ? high(2) + high(3) : pins.slice(0, 2 * bits)
          .reduce((value, _, pin) => value + high(pin) * 2 ** (pin % bits), high(3 * bits));
        for (let bit = 0; bit <= bits; bit++) voltageSource(pins[half ? bit : bit === bits ? 3 * bits + 1 : 2 * bits + bit]!,
          -1, this.sourceIndices[i]! + bit, Math.floor(value / 2 ** bit) % 2 ? 5 : 0);
      } else if (e.kind === "digital-comparator") {
        const bits = e.params[0]!, pins = this.nodes[i]!;
        // The comparator samples the completed interval once, even while PN
        // junctions request additional solves. Saved outputs drive interval one.
        const words = [0, 1].map(word => pins.slice(word * bits, (word + 1) * bits)
          .reduce((value, node, bit) => value + (node >= 0 && this.solution[node]! > 2.5 ? 2 ** bit : 0), 0));
        const selected = words[0]! < words[1]! ? 0 : words[0] === words[1] ? 1 : 2;
        for (let pin = 0; pin < 3; pin++) voltageSource(pins[2 * bits + pin]!, -1, this.sourceIndices[i]! + pin,
          this.steps === 1 ? e.params[pin + 2]! : pin === selected ? 5 : 0);
      } else if (e.kind === "segment-decoder") {
        const pins = this.nodes[i]!;
        const value = pins.slice(7).reduce((value, node) => 2 * value + (node >= 0 && this.solution[node]! > 2.5 ? 1 : 0), 0);
        const mask = this.steps === 1 ? 0
          : [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f, 0x77, 0x7c, 0x39, 0x5e, 0x79, 0x71][value]!;
        for (let pin = 0; pin < 7; pin++) voltageSource(pins[pin]!, -1, this.sourceIndices[i]! + pin, mask & (1 << pin) ? 5 : 0);
      } else if (e.kind === "led-matrix" || e.kind === "segment-display" && e.params[2] === 1) {
        const thermal = 3.73 * .025865, saturation = 9.32e-11;
        this.work += displayJunctions[i]!.length * 16;
        if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
        for (const [bit, [pin, common]] of displayJunctions[i]!.entries()) {
          let voltage = at(pin) - at(common);
          const previous = displayVoltages[i]![bit]!, critical = thermal * Math.log(thermal / (Math.SQRT2 * saturation));
          if (voltage > critical && Math.abs(voltage - previous) > 2 * thermal) {
            junctionLimited = true;
            const ratio = 1 + (voltage - previous) / thermal;
            voltage = previous > 0 ? ratio > 0 ? previous + thermal * Math.log(ratio) : critical : thermal * Math.log(voltage / thermal);
          }
          displayVoltages[i]![bit] = voltage;
          const model = junction(voltage, e), g = model.conductance + .01 * saturation;
          conductance(pin, common, g); current(pin, common, model.current - g * voltage);
        }
      } else if (e.kind === "decimal-display" || e.kind === "segment-display") {
        // Numeric displays sample the completed interval, not analog iterations
        // or the imported gate outputs used to seed the first solve.
        const inputs = e.kind === "decimal-display" ? this.solution : sampled;
        digital[i] = e.kind === "segment-display" && this.steps === 1 && iteration === 0 ? 0
          : this.nodes[i]!.reduce((value, node, bit) => value + (node >= 0 && inputs[node]! > 2.5 ? 2 ** bit : 0), 0);
      } else if (e.kind === "custom-logic") {
        const model = e.customLogic!, state = customLogic.get(i)!, pins = this.nodes[i]!, inputs = model.inputs.length;
        if (iteration === 0) {
          const values = [...pins.slice(0, inputs).map(pin => pin >= 0 && sampled[pin]! > 2.5), ...state.outputs];
          if (state.ready) for (const [pattern, output] of model.rules) {
            this.work += pattern.length + output.length;
            if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
            const letters = new Map<string, boolean>();
            const matches = [...pattern].every((symbol, pin) => {
              const value = values[pin]!;
              if (symbol === "?") return true;
              if (symbol === "0" || symbol === "1") return value === (symbol === "1");
              if (symbol === "+") return value && !state.previous[pin];
              if (symbol === "-") return !value && state.previous[pin]!;
              if (letters.has(symbol)) return value === letters.get(symbol);
              letters.set(symbol, value); return true;
            });
            if (!matches) continue;
            // A disconnected output retains its bit and weak source voltage.
            state.disabled = [...output].map(symbol => symbol === "_");
            state.outputs = [...output].map((symbol, pin) => symbol === "_" ? state.outputs[pin]! : symbol === "1" || symbol !== "0" && letters.get(symbol)!);
            break;
          }
          state.ready = true; state.previous = [...values.slice(0, inputs), ...state.outputs];
        }
        for (let output = 0; output < model.outputs.length; output++) {
          const pin = pins[inputs + output]!, value = state.outputs[output] ? e.params[0]! : 0;
          if (model.triState) {
            const g = state.disabled[output] ? 1e-8 : 1000;
            conductance(pin, -1, g); current(pin, -1, -g * value);
          } else voltageSource(pin, -1, this.sourceIndices[i]! + output, value);
        }
      } else if (e.kind === "sequence-generator") {
        const pins = this.nodes[i]!, count = e.params[0]!;
        if (iteration === 0) {
          const high = pins[0]! >= 0 && sampled[pins[0]!]! > 2.5;
          // Position zero is the unclocked/reset state. Sample the previous
          // completed interval, including the first rising clock after load.
          if (high && !clockHigh[i]) digital[i] = digital[i]! < count + 1 ? digital[i]! + 1 : count + 1;
          if (!(e.flags & 4) && digital[i]! > count) digital[i] = 1;
          clockHigh[i] = high;
        }
        const bit = digital[i]! - 1;
        const high = bit >= 0 && bit < count && ((e.params[2 + Math.floor(bit / 32)]! >>> (bit % 32)) & 1);
        voltageSource(pins[1]!, -1, this.sourceIndices[i]!, high ? e.params[1]! : 0);
      } else if (e.kind === "shift-register") {
        const pins = this.nodes[i]!, count = e.params[0]!, parallel = e.type === "PisoShift";
        if (this.steps > 1 && iteration === 0) {
          const high = at(pins[1]!) > 2.5, rising = high && !clockHigh[i];
          if (parallel) {
            const previous = parallelLoads.get(i)!, load = at(pins[0]!) > 2.5, serial = Boolean(e.flags & 2), synchronous = serial && Boolean(e.flags & 4);
            let output = previous.output;
            if (synchronous ? rising && !load : load && !previous.high) {
              digital[i] = pins.slice(serial ? 4 : 3).reduce((word, pin, bit) => word + (at(pin) > 2.5 ? 2 ** bit : 0), 0) * (serial ? 1 : 2);
              if (serial) output = digital[i]! % 2 ? 5 : 0;
            }
            if (rising && !(synchronous && !load)) {
              digital[i] = Math.floor(digital[i]! / 2) + (serial && at(pins[3]!) > 2.5 ? 2 ** (count - 1) : 0);
              output = digital[i]! % 2 ? 5 : 0;
            }
            if (synchronous) output = digital[i]! % 2 ? 5 : 0;
            parallelLoads.set(i, { high: load, output });
          } else if (rising) digital[i] = (2 * digital[i]! + (at(pins[0]!) > 2.5 ? 1 : 0)) % 2 ** count;
          clockHigh[i] = high;
        }
        if (parallel) voltageSource(pins[2]!, -1, this.sourceIndices[i]!, parallelLoads.get(i)!.output);
        else for (let bit = 0; bit < count; bit++) voltageSource(pins[bit + 2]!, -1, this.sourceIndices[i]! + bit,
          Math.floor(digital[i]! / 2 ** bit) % 2 ? 5 : 0);
      } else if (e.kind === "latch") {
        const pins = this.nodes[i]!, count = e.params[0]!;
        if (this.steps > 1 && iteration === 0) {
          const high = at(pins[2 * count]!) > 2.5;
          if (high && (e.flags & 4 || !clockHigh[i]))
            digital[i] = pins.slice(0, count).reduce((word, pin, bit) => word + (at(pin) > 2.5 ? 2 ** bit : 0), 0);
          if (e.flags & 8 && at(pins[2 * count + 1]!) > 2.5) digital[i] = 0;
          clockHigh[i] = high;
        }
        for (let bit = 0; bit < count; bit++) voltageSource(pins[count + bit]!, -1, this.sourceIndices[i]! + bit,
          Math.floor(digital[i]! / 2 ** bit) % 2 ? 5 : 0);
      } else if (e.kind === "loadable-counter") {
        const pins = this.nodes[i]!, count = e.params[0]!, modulus = e.params[1] || (1 << count);
        if (this.steps > 1 && iteration === 0) {
          const high = at(pins[2 * count]!) > 2.5;
          let word = digital[i]! % 2 ** count, updated = false;
          if (high && !clockHigh[i]) {
            if (at(pins[2 * count + 4]!) <= 2.5) {
              word = pins.slice(count, 2 * count).reduce((value, pin) => 2 * value + (at(pin) > 2.5 ? 1 : 0), 0);
              updated = true;
            } else if (at(pins[2 * count + 2]!) > 2.5 && at(pins[2 * count + 5]!) > 2.5) {
              word = ((count === 32 ? word | 0 : word) + 1) % modulus; updated = true;
            }
          }
          if (at(pins[2 * count + 1]!) <= 2.5) { word = 0; updated = true; }
          // Saved Q pins do not initialize the terminal-count latch.
          if (updated) digital[i] = (word < 0 ? word + 2 ** count : word) + (word === modulus - 1 ? 2 ** count : 0);
          clockHigh[i] = high;
        }
        for (let bit = 0; bit < count; bit++) voltageSource(pins[bit]!, -1, this.sourceIndices[i]! + bit,
          Math.floor(digital[i]! / 2 ** (count - 1 - bit)) % 2 ? 5 : 0);
        voltageSource(pins[2 * count + 3]!, -1, this.sourceIndices[i]! + count,
          digital[i]! >= 2 ** count && this.state.elements[i]!.voltages[2 * count + 5]! > 2.5 ? 5 : 0);
      } else if (e.kind === "binary-counter") {
        const pins = this.nodes[i]!, count = e.params[0]!, modulus = e.params[2] || 2 ** count;
        if (this.steps > 1 && iteration === 0) {
          const high = at(pins[0]!) > 2.5;
          if (high !== clockHigh[i] && high !== Boolean(e.flags & 8)) {
            const direction = e.flags & 4 && at(pins[count + 2]!) > 2.5 ? -1 : 1;
            digital[i] = (digital[i]! + direction + modulus) % modulus;
          }
          if ((at(pins[1]!) > 2.5) !== Boolean(e.params[1])) digital[i] = 0;
          clockHigh[i] = high;
        }
        for (let bit = 0; bit < count; bit++) voltageSource(pins[bit + 2]!, -1, this.sourceIndices[i]! + bit,
          Math.floor(digital[i]! / 2 ** (count - 1 - bit)) % 2 ? 5 : 0);
      } else if (e.kind === "flip-flop") {
        const pins = this.nodes[i]!, d = e.type !== "156", clock = d ? 3 : 1, output = d ? 1 : 3;
        // Saved outputs and the initial clock level survive the first step.
        // Like the timer latch, flip-flops sample once per timestep, even when
        // analog devices require more solves and propagate feedback reset.
        if (this.steps > 1 && iteration === 0) {
          const high = at(pins[clock]!) > 2.5, rising = d || Boolean(e.flags & 4);
          if (high !== clockHigh[i] && high === rising) {
            const q = e.type === "193" ? Boolean(digital[i]! & 1) !== (at(pins[0]!) > 2.5) : d ? at(pins[0]!) > 2.5
              : digital[i]! & 1 ? at(pins[2]!) <= 2.5 : at(pins[0]!) > 2.5;
            digital[i] = q ? 1 : 2;
          }
          digital[i] = digital[i]! & 1 ? 1 : 2;
          const inverted = e.type !== "193" && Boolean(e.flags & 8);
          const reset = pins[d ? 4 : 5], set = d ? pins[5] : undefined;
          const resetting = reset !== undefined && (at(reset) > 2.5) !== inverted;
          const setting = set !== undefined && (at(set) > 2.5) !== inverted;
          if (resetting || setting) digital[i] = e.type === "193" ? resetting ? 2 : 1 : (setting ? 1 : 0) | (resetting ? 2 : 0);
          clockHigh[i] = high;
        }
        voltageSource(pins[output]!, -1, this.sourceIndices[i]!, digital[i]! & 1 ? 5 : 0);
        voltageSource(pins[output + 1]!, -1, this.sourceIndices[i]! + 1, digital[i]! & 2 ? 5 : 0);
      } else if (e.kind === "timer") {
        const pins = this.nodes[i]!, [discharge, , , supply, control, out] = pins as [number, number, number, number, number, number];
        const ground = pins[7] ?? -1, reset = pins[6];
        conductance(supply, control, 1 / 5000);
        conductance(control, ground, 1 / 10000);
        // The latch samples completed terminal voltages once per timestep.
        // Re-evaluating it during Newton iterations moves oscillator edges early.
        if (iteration === 0) {
          const saved = previous.voltages, groundVoltage = saved[7] ?? 0;
          const thresholdVoltage = saved[4]! - groundVoltage;
          if (saved[2]! - groundVoltage >= thresholdVoltage) digital[i] = 0;
          if (saved[1]! - groundVoltage < thresholdVoltage / 2) digital[i] = 1;
          if (reset !== undefined && saved[6]! - groundVoltage < 0.7) digital[i] = 0;
        }
        if (!digital[i]) conductance(discharge, ground, 0.1);
        conductance(out, digital[i] ? supply : ground, 1);
      } else if (e.kind === "decade") {
        const pins = this.nodes[i]!;
        const count = e.params[0]!, enable = pins[count + 2];
        if (this.steps > 1 && iteration === 0) {
          const high = at(pins[0]!) > 2.5;
          if (high && !clockHigh[i] && (enable === undefined || at(enable) <= 2.5)) {
            // Saved files can contain multiple high pins. Advance only the
            // first high pin, preserving the others until reset or collision.
            for (let bit = 0; bit < count; bit++) if (digital[i]! & (1 << bit)) {
              digital[i] = (digital[i]! & ~(1 << bit)) | (1 << ((bit + 1) % count));
              break;
            }
          }
          if (at(pins[1]!) <= 2.5 || !digital[i]) digital[i] = 1;
          clockHigh[i] = high;
        }
        for (let pin = 2; pin < count + 2; pin++) voltageSource(pins[pin]!, -1, this.sourceIndices[i]! + pin - 2, digital[i]! & (1 << (pin - 2)) ? 5 : 0);
      }
    }
    // Positive-feedback startup can have an unstable linear root. Preserve the
    // equations to distinguish it from a stable low-gain amplifier, including
    // recovery from a tolerated linear output outside its rails. Other later
    // switched-feedback controls deliberately retain their linear roots.
    let startupMatrix: Float64Array[] | undefined;
    if (this.solverCircuit.elements.some((e, i) => e.kind === "norton" || e.kind === "opamp" && (this.steps === 1 || recoverRails.has(i) || previousRails.has(i)))) {
      this.work += this.size ** 2;
      if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
      startupMatrix = matrix.map(row => row.slice());
    }
    // The unit-output response distinguishes unstable positive feedback from
    // stable feedback without treating floating-point noise as a feedback path.
    // Recompute each interval so changed switch contacts are included.
    if (iteration === 0) for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "opamp") {
      const output = this.amplifierNodes[i]![2]!;
      if (output < 0) continue;
      this.work += this.size ** 2 + this.size;
      if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
      const unit = new Float64Array(this.size);
      unit[this.sourceIndices[i]!] = 1;
      const response = this.solve(matrix.map(row => row.slice()), unit);
      if (e.params[2]! * (1 - 1 / response[output]!) > 1e-4) positiveFeedback.add(i);
    }
    const next = this.solve(matrix, rhs);
    let delta = 0;
    for (let i = 0; i < this.nodeCount; i++) delta = Math.max(delta, Math.abs(next[i]! - solution[i]!));
    // Motor source terms follow the last solved electrical and mechanical state.
    // Backward-Euler history remains fixed throughout this integration interval.
    for (const [i, trial] of motorTrials) {
      const e = this.solverCircuit.elements[i]!, previous = this.state.elements[i]!;
      const [a = -1, b = -1] = this.nodes[i]!;
      const voltage = (a < 0 ? 0 : next[a]!) - (b < 0 ? 0 : next[b]!);
      const inductive = e.params[0]! / timeStep, inertia = e.params[4]! / timeStep;
      // The public zero-friction mechanical branch leaves the shaft stopped.
      const angularVelocity = e.params[5] === 0 ? 0
        : (inertia * previous.angularVelocity! + e.params[2]! * trial.current) / (inertia + e.params[5]!);
      trial.current = (voltage - e.params[3]! * trial.angularVelocity + inductive * previous.current) / (e.params[1]! + inductive);
      trial.angularVelocity = angularVelocity;
    }
    // An off diode bridge leaves the capacitor's common-mode voltage weakly
    // constrained by leakage. Matrix roundoff can move that potential while
    // all branch equations are already satisfied. Check junction KCL residuals
    // instead of requiring an arbitrary common-mode voltage to stop moving.
    const devicesConverged = this.solverCircuit.elements.every((e, i) => {
      if (e.kind === "opamp" || e.kind === "comparator" || e.kind === "norton") {
        if (e.kind === "norton") {
          const [plus = -1, minus = -1] = this.nodes[i]!;
          const vp = plus < 0 ? 0 : next[plus]!, vm = minus < 0 ? 0 : next[minus]!;
          if (![vp, vm, -vm].every((v, branch) => Math.abs(v - nortonVoltages[i]![branch]!) < .01)) return false;
        }
        const [minus = -1, plus = -1] = this.amplifierNodes[i]!;
        const midpoint = e.params[0]! / 2 + e.params[1]! / 2;
        const afterInput = (plus < 0 ? 0 : next[plus]!) - (minus < 0 ? 0 : next[minus]!);
        const after = midpoint + e.params[2]! * afterInput;
        // Live step probes retain a saturated segment when the input changes
        // by at most 0.1 V. A linear segment leaving the rails still requires
        // another solve, even with a tiny differential-input correction.
        const sampledInput = (plus < 0 ? 0 : sampled[plus]!) - (minus < 0 ? 0 : sampled[minus]!);
        // Loaded amplifier controls retain a linear output up to 0.1 V past
        // either rail for one interval, then stamp the saturated segment.
        const railTolerance = .1;
        // Public seeded controls sometimes revisit a small saturated reversal.
        // Always retaining the old segment accumulates oscillator phase error.
        // Keep the stream deterministic, separate from electrical noise, and
        // restart it on Reset. Linear-band crossings do not consume a draw.
        const knee = (e.params[0]! - e.params[1]!) / (2 * e.params[2]!);
        if ((e.kind === "opamp" && positiveFeedback.has(i) || e.kind === "norton") && !opampLinear[i] && Math.abs(afterInput) > knee
          && afterInput * sampledInput < 0 && Math.abs(afterInput - sampledInput) <= .1) {
          for (let draw = 0; draw < 2; draw++) {
            this.work += 8;
            if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
            this.amplifierRandom = (Math.imul(this.amplifierRandom, 1664525) + 1013904223) >>> 0;
            if (Math.floor(this.amplifierRandom / 4294967296 * 2147483647) % 4 === 1) break;
            if (draw === 0 && startupMatrix) {
              const output = this.amplifierNodes[i]![2]!;
              if (output < 0) break;
              this.work += this.size ** 2;
              if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
              const unit = new Float64Array(this.size);
              unit[this.sourceIndices[i]!] = 1;
              const response = this.solve(startupMatrix.map(row => row.slice()), unit);
              // Open-loop and stable feedback controls retain their interval.
              // Only unstable positive feedback can revisit the opposite rail.
              if (e.params[2]! * (1 - 1 / response[output]!) <= 1e-4) break;
            }
            if (draw === 1) {
              // This crossing already consumed its segment decision.
              if (e.kind === "norton") opampInputs[i] = afterInput;
              return false;
            }
          }
        }
        if (e.kind === "norton" && !opampLinear[i] && Math.abs(afterInput) <= knee && startupMatrix) {
          const output = this.amplifierNodes[i]![2]!;
          this.work += this.size ** 2;
          if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
          const unit = new Float64Array(this.size);
          unit[this.sourceIndices[i]!] = 1;
          const response = this.solve(startupMatrix.map(row => row.slice()), unit);
          // Entering the linear band destabilizes positive feedback even before
          // the input changes sign. Independent open-loop controls keep their rail.
          if (e.params[2]! * (1 - 1 / response[output]!) > 1e-4) {
            startupRails.set(i, opampInputs[i]! < 0 ? e.params[0]! : e.params[1]!);
            opampInputs[i] = afterInput;
            return false;
          }
        }
        return Math.abs(afterInput - sampledInput) <= .1
          && (!opampLinear[i] || (after >= e.params[1]! - railTolerance && after <= e.params[0]! + railTolerance));
      }
      if (e.kind === "transistor" || e.kind === "mosfet" || e.kind === "jfet") {
        const pins = this.nodes[i]!, after = pins.map(node => node < 0 ? 0 : next[node]!);
        if (e.kind === "transistor") {
          // Live startup probes settle when both limited junction corrections
          // are below 10 mV.
          return [1, 2].every(pin => Math.abs(e.params[0]! * (after[0]! - after[pin]!) - bipolarVoltages[i]![pin - 1]!) < (e.type === "IGBT" && e.params[10] ? .001 : .01));
        }
        // Live controls require all FET terminal corrections below 10 mV,
        // tightening to 100 microvolts for channels with beta greater than 1.
        const tolerance = e.params[1]! > 1 ? .0001 : .01;
        const body = pins.length === 4 ? 3 : e.flags & 1 ? 2 : 1, polarity = e.flags & 1 ? -1 : 1;
        return after.slice(0, 3).every((value, pin) => Math.abs(value - channelVoltages[i]![pin]!) < tolerance)
          && (e.kind === "jfet" || !(e.flags & 32) || [1, 2].every(pin => pin === body || Math.abs(polarity * (after[body]! - after[pin]!) - bodyVoltages[i]![pin - 1]!) < .01));
      }
      if (e.kind === "diac") return this.diacNodes[i]!.every((node, branch) => {
        const pin = this.nodes[i]![branch]!;
        return Math.abs((pin < 0 ? 0 : next[pin]!) - next[node]! - diacVoltages[i]![branch]!) < .01;
      });
      if (e.kind === "triac") {
        const pins = this.nodes[i]!, voltage = (node: number): number => node < 0 ? 0 : next[node]!;
        return [1, 2].every(pin => Math.abs((voltage(pins[0]!) - voltage(pins[pin]!)) - (at(pins[0]!) - at(pins[pin]!))) < .01)
          && [1, -1].every((polarity, branch) => Math.abs(polarity * (voltage(pins[0]!) - voltage(this.thyristorNodes[i]!)) - triacVoltages[i]![branch]!) < .01);
      }
      if (e.kind === "scr") {
        const pins = this.nodes[i]!, voltage = (node: number): number => node < 0 ? 0 : next[node]!;
        return [1, 2].every(pin => Math.abs((voltage(pins[0]!) - voltage(pins[pin]!)) - (at(pins[0]!) - at(pins[pin]!))) < .01)
          && Math.abs(voltage(pins[0]!) - voltage(this.thyristorNodes[i]!) - thyristorVoltages[i]!) < .01;
      }
      // Triodes use the full nodal tolerance, without PN-junction early exit.
      if (e.kind === "triode") return false;
      if (e.kind === "led-matrix" || e.kind === "segment-display" && e.params[2] === 1) {
        return displayJunctions[i]!.every(([pin, common], bit) => Math.abs((pin < 0 ? 0 : next[pin]!) - (common < 0 ? 0 : next[common]!) - displayVoltages[i]![bit]!) < .01);
      }
      if (e.kind !== "diode" && e.kind !== "led") return true;
      const [a = -1, b = -1] = this.junctionNodes[i]!;
      // Amplifier damping can hide a large change in the solved junction voltage.
      // Require the actual terminal correction to settle too, before accepting
      // the tangent computed from that damped guess.
      return Math.abs((a < 0 ? 0 : next[a]!) - (b < 0 ? 0 : next[b]!) - diodeVoltages[i]!) < .01
        && (!amplifierDamped || Math.abs((a < 0 ? 0 : next[a]! - sampled[a]!) - (b < 0 ? 0 : next[b]! - sampled[b]!)) < .01);
    });
    // SRAM captures writes from the solved terminals, including analog substeps.
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "sram") {
      const pins = this.nodes[i]!, at = (pin: number): number => pins[pin]! < 0 ? 0 : next[pins[pin]!]!;
      if (at(0) >= 2.5) continue;
      const addressBits = e.params[0]!, dataBits = e.params[1]!, start = addressBits + 2 + (e.flags & 8 ? dataBits : 0);
      const address = pins.slice(2, addressBits + 2).reduce((value, _, bit) => 2 * value + (at(bit + 2) > 2.5 ? 1 : 0), 0) | 0;
      const value = pins.slice(start, start + dataBits).reduce((value, _, bit) => 2 * value + (at(start + bit) > 2.5 ? 1 : 0), 0);
      this.memoryWords.get(i)!.set(address, value);
    }
    const controlledConverged = this.solverCircuit.elements.every((e, i) => {
      if (e.expression === undefined && e.kind !== "photocurrent") return true;
      const before = this.expressionValue(i, solution, timeStep), after = this.expressionValue(i, next, timeStep);
      if (e.kind === "photocurrent") return Math.abs(after.inputs.get("current")! - before.inputs.get("current")!) < .0001;
      if (e.kind === "controlled-current") {
        // Constant-output feedback probes isolate the tolerance changes after
        // ten and two hundred solves, independently of the transfer function.
        const tolerance = iteration >= 199 ? .1 : iteration >= 9 ? .01 : .001;
        return [...before.inputs].every(([name, value]) => Math.abs(after.inputs.get(name)! - value) <= tolerance);
      }
      const pins = this.nodes[i]!, count = e.params[0]!;
      const positive = count ? pins[count]! : pins[1]!, negative = count ? pins[count + 1]! : pins[0]!;
      const output = (positive < 0 ? 0 : next[positive]!) - (negative < 0 ? 0 : next[negative]!);
      // Loaded voltage-source probes accept at most 1% output error, even
      // below a nanovolt. An absolute cutoff changes startup gate propagation.
      return [...before.inputs].every(([name, value]) => Math.abs(after.inputs.get(name)! - value) <= .001)
        && Math.abs(after.value - output) <= Math.abs(after.value) * .01;
    });
    // An unchanged linear solution outside amplifier rails is not converged.
    // It must stamp a valid segment even when consecutive matrices agree.
    const amplifierOutsideRails = this.solverCircuit.elements.some((e, i) => (e.kind === "norton" || e.kind === "opamp") && opampLinear[i]
      && (next[this.amplifierNodes[i]![2]!]! < e.params[1]! - .1 || next[this.amplifierNodes[i]![2]!]! > e.params[0]! + .1));
    if (controlledConverged && (!nonlinear || (!channelLimited && !opampTransition && ((!junctionLimited && delta < 1e-8 && !amplifierOutsideRails) || devicesConverged)))) {
      if (startupMatrix) {
        // Test the feedback selected by the solved control terminals. A switch
        // opening on startup must not seed a rail through its old closed path.
        for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "analog-switch") {
          const pins = this.nodes[i]!, control = pins.at(-1)!;
          const closed = ((control < 0 ? 0 : next[control]!) >= e.params[2]!) !== !!(e.flags & 1);
          if (Number(closed) === digital[i]) continue;
          const difference = 1 / e.params[closed ? 0 : 1]! - 1 / e.params[closed ? 1 : 0]!;
          for (let branch = 1; branch <= (e.type === "160" ? 2 : 1); branch++) {
            const a = pins[0]!, b = pins[branch]!, g = branch === 1 ? difference : -difference;
            if (a >= 0) startupMatrix[a]![a] = startupMatrix[a]![a]! + g;
            if (b >= 0) startupMatrix[b]![b] = startupMatrix[b]![b]! + g;
            if (a >= 0 && b >= 0) {
              startupMatrix[a]![b] = startupMatrix[a]![b]! - g;
              startupMatrix[b]![a] = startupMatrix[b]![a]! - g;
            }
          }
        }
        let unstable = false;
        for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "opamp" && (this.steps === 1 || recoverRails.has(i) || previousRails.has(i))) {
          const output = this.amplifierNodes[i]![2]!;
          if (output < 0) continue;
          this.work += this.size ** 2;
          if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
          const unit = new Float64Array(this.size);
          unit[this.sourceIndices[i]!] = 1;
          const response = this.solve(startupMatrix.map(row => row.slice()), unit);
          const [minus = -1, plus = -1] = this.amplifierNodes[i]!;
          const midpoint = e.params[0]! / 2 + e.params[1]! / 2;
          const afterInput = (plus < 0 ? 0 : next[plus]!) - (minus < 0 ? 0 : next[minus]!);
          const before = midpoint + e.params[2]! * opampInputs[i]!;
          const after = midpoint + e.params[2]! * afterInput;
          // With saturated gain g, the response is 1/(1-g*feedback). Only
          // unstable positive feedback needs another solve after crossing back
          // through a rail. Stable followers retain their measured tolerance.
          if (!opampLinear[i] && e.params[2]! * (1 - 1 / response[output]!) > 1e-4
            && (previousRails.has(i) && !recoverRails.has(i) ? after > e.params[1]! && after < e.params[0]!
              : before < e.params[1]! ? after > e.params[1]! : after < e.params[0]!)) {
            if (this.steps === 1 || previousRails.has(i)) startupRails.set(i, before < e.params[1]! ? e.params[0]! : e.params[1]!);
            unstable = true;
          }
          const inside = next[output]! >= e.params[1]! && next[output]! <= e.params[0]!;
          if (opampLinear[i] && response[output]! < 0 && (this.steps === 1 ? inside : !inside)) {
            const previous = this.steps === 1 ? this.state.elements[i]!.voltages[2]! : solution[output]!;
            startupRails.set(i, next[output]! > previous ? e.params[1]! : e.params[0]!);
            opampReversed.add(i);
            unstable = true;
          }
        }
        if (unstable) { solution = next; sampled = next; continue; }
      }
      // Public seeded traces evaluate the final segment decision even when
      // convergence means its matrix is never solved. Keep that draw so the
      // next interval starts with the same decision stream.
      for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "opamp" && !positiveFeedback.has(i)) {
        const [minus = -1, plus = -1] = this.amplifierNodes[i]!;
        const difference = (plus < 0 ? 0 : next[plus]!) - (minus < 0 ? 0 : next[minus]!);
        const value = e.params[0]! / 2 + e.params[1]! / 2 + e.params[2]! * difference;
        if ((value > e.params[0]! || value < e.params[1]!) && difference * opampInputs[i]! < 0) {
          this.work += 8;
          if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
          this.amplifierRandom = (Math.imul(this.amplifierRandom, 1664525) + 1013904223) >>> 0;
        }
      }
      solution = next; converged = true; iterations = iteration + 1;
      for (const [i, e] of this.solverCircuit.elements.entries()) if (e.expression !== undefined)
        this.expressionGuesses.set(i, this.expressionValue(i, next, timeStep).inputs);
      break;
    }
    // Gates sample the last solved terminals, before numerical damping changes
    // the analog guess. Damping must not delay a fixed logic input crossing.
    sampled = next;
    // Damping bounds junction voltage changes while Newton finds the operating point.
    let damping = 1;
    amplifierDamped = false;
    // PN junctions limit their own stamp voltages. A global nodal bound
    // changes their startup merely because a high-impedance observer is added.
    // Keep the normal startup path that resolves symmetric CMOS latches. If
    // it stalls, reserve half the actual attempt budget to damp all FET terminals
    // together: floating gate guesses can otherwise jump between remote bias
    // points despite the source/drain stamp limits.
    // High-voltage switching can need more than 50 local 0.5 V corrections.
    if (hasFet && iteration >= Math.floor(maxIterations / 2)) for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "mosfet" || e.kind === "jfet") {
      for (const node of this.nodes[i]!) if (node >= 0 && next[node] !== solution[node])
        damping = Math.min(damping, (0.5 + 0.1 * Math.abs(solution[node]!)) / Math.abs(next[node]! - solution[node]!));
    }
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.kind === "opamp" || e.kind === "comparator") {
      const [minus = -1, plus = -1, output = -1] = this.amplifierNodes[i]!;
      const before = at(plus) - at(minus), after = (plus < 0 ? 0 : next[plus]!) - (minus < 0 ? 0 : next[minus]!);
      const midpoint = e.params[0]! / 2 + e.params[1]! / 2;
      const low = (e.params[1]! - midpoint) / e.params[2]!, high = (e.params[0]! - midpoint) / e.params[2]!, middle = 0;
      const outputChange = (output < 0 ? 0 : next[output]!) - at(output);
      // A feedback correction that crosses both knees must visit the linear
      // segment. Positive feedback is allowed to switch directly between rails.
      if ((e.kind === "comparator" || positiveFeedback.has(i)) && (after - before) * outputChange < 0 && ((before < low && after > middle) || (before > high && after < middle))) {
        damping = Math.min(damping, (middle - before) / (after - before));
        amplifierDamped = true;
      }
    }
    for (const [i, e] of this.solverCircuit.elements.entries()) {
      // The optocoupler input limits its own junction. Damping the isolated
      // receiver as well changes its measured startup. Keep the shared bound
      // for coupled transistor/diode branches, including transformer startup.
      if (e.kind === "mosfet" || e.type === "175" || e.type === "z" || e.type === "Optocoupler" || e.type === "IGBT" || this.junctionNodes[i] !== this.nodes[i] || !hasBipolar && (e.type === "d" || e.kind === "led")) continue;
      const pins = this.junctionNodes[i]!;
      const count = e.kind === "jfet" || e.kind === "diode" || e.kind === "led" ? 2 : 0;
      for (let pin = 1; pin < count; pin++) {
        const a = pins[0]!, b = pins[pin]!;
        const polarity = e.kind === "jfet" && e.flags & 1 ? -1 : 1;
        const oldVoltage = polarity * (at(a) - at(b));
        const newVoltage = polarity * ((a < 0 ? 0 : next[a]!) - (b < 0 ? 0 : next[b]!));
        // Reverse-biased junctions can move freely. Bound forward excursions
        // before their exponential current overwhelms the Newton linearization.
        const ceiling = Math.max(0.5, oldVoltage + 0.1);
        // Let local PN limits converge first. A shared bound would change a
        // transistor merely because a separate diode branch was added.
        if (iteration >= Math.floor(Math.min(100, this.limits.maxIterations) / 2) && newVoltage > ceiling)
          damping = Math.min(damping, (ceiling - oldVoltage) / (newVoltage - oldVoltage));
      }
    }
    for (let i = 0; i < next.length; i++) solution[i] = solution[i]! + damping * (next[i]! - solution[i]!);
    // A sampled digital branch fixes its output for this solve. Analog damping
    // must not move that output through a comparator's linear region.
    for (const [i, e] of this.solverCircuit.elements.entries()) if (["schmitt", "inverter", "and", "nand", "or", "nor", "xor", "xnor"].includes(e.kind)) {
      const output = this.nodes[i]!.at(-1)!;
      if (output >= 0) solution[output] = next[output]!;
    }
    }
    if (!converged) return 0;
    // Expression evaluation can exhaust work; finish it before committing histories.
    const expressionOutputs = new Map<number, number>();
    for (const [i, e] of this.solverCircuit.elements.entries()) if (e.expression !== undefined)
      expressionOutputs.set(i, this.expressionValue(i, solution, timeStep).value);
    this.work += expressionOutputs.size;
    if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
    const voltageAt = (node: number): number => node < 0 ? 0 : solution[node]!;
    const nextTailCharges = new Map<number, { charge: number; current: number }>();
    const nextVaractorCurrents = new Map<number, number>();
    const nextCrystals = new Map(this.crystals);
    const nextThreePhaseMotors = new Map(this.threePhaseMotors);
    const nextBatteries = new Map(this.batteries);
    const adaptive = !!((this.circuit.flags ?? 0) & 64);
    const wattmeters = adaptive ? new Map([...this.wattmeters].map(([i, meter]) => [i, { ...meter }])) : this.wattmeters;
    if (adaptive) this.work += this.wattmeters.size * 8;
    const elements: ElementState[] = this.solverCircuit.elements.map((e, i) => {
      const voltages = this.nodes[i]!.map(voltageAt);
      let ledBrightness: number[] | undefined;
      const outputDevice = ["opamp", "comparator", "norton", "inverter", "schmitt", "and", "nand", "or", "nor", "xor", "xnor"].includes(e.kind);
      const voltage = e.type === "IGBT" && e.kind === "subcircuit" ? voltages[1]! - voltages[2]! : e.kind === "bus-input" || e.kind === "label" ? voltages[0]! : e.kind === "bus-splitter" ? 0 : e.kind === "wire" ? voltages[0]! - voltages[voltages.length / 2]! : e.kind === "wattmeter" ? voltages[1]! - voltages[0]! : e.kind === "triode" ? voltages[0]! - voltages[2]! : e.kind === "timer" ? voltages[5]! - (voltages[7] ?? 0) : outputDevice ? voltages.at(-1)! : (voltages[0] ?? 0) - (voltages[1] ?? 0);
      let amperes = 0;
      if (e.kind === "resistor" || e.kind === "probe" && e.params[0]! > 0) amperes = voltage / e.params[0]!;
      let motor: { angularVelocity: number; rotorAngle: number; windingCharges?: readonly number[] } | undefined;
      if (e.kind === "dc-motor") {
        const previous = this.state.elements[i]!, trial = motorTrials.get(i)!;
        amperes = trial.current;
        const angularVelocity = trial.angularVelocity;
        // rotorAngle is the displayed angle; native drawing scales shaft motion by the gear ratio.
        const rotorAngle = (previous.rotorAngle! + previous.angularVelocity! * timeStep * e.params[6]!) % (2 * Math.PI);
        if (![angularVelocity, rotorAngle].every(Number.isFinite)) throw new Error("circuit numerical overflow");
        motor = { angularVelocity, rotorAngle };
      }
      if (e.kind === "relay-coil") amperes = (voltage + this.state.elements[i]!.current * e.params[0]! / timeStep) / (e.params[3]! + e.params[0]! / timeStep);
      if (e.kind === "relay-contact") amperes = voltage / e.params[relayContacts.get(i) ? 0 : 1]!;
      if (e.kind === "fuse") amperes = voltage / fuses.get(i)!.resistance;
      if (e.kind === "lamp") amperes = voltage / lamps.get(i)!.resistance;
      if (e.kind === "diac") amperes = ((voltageAt(this.diacNodes[i]![0]!) - voltages[1]!)
        - (voltageAt(this.diacNodes[i]![1]!) - voltages[0]!)) / e.params[digital[i] ? 0 : 1]!;
      if (e.kind === "spark-gap") amperes = voltage / e.params[digital[i] ? 0 : 1]!;
      if (e.kind === "memristor") amperes = voltage / memristors.get(i)!.resistance;
      if (e.kind === "crystal") {
        const c = crystals.get(i)!, history = this.crystals.get(i)!;
        const parallelCurrent = c.parallelConductance * voltage + c.parallelSource;
        const seriesCurrent = c.seriesConductance * voltage + c.seriesSource;
        const seriesVoltage = history.seriesVoltage + c.seriesResistance * (seriesCurrent + (this.steps === 1 ? 0 : history.seriesCurrent));
        const inductorVoltage = c.inductorResistance * (seriesCurrent - history.seriesCurrent) - history.inductorVoltage;
        if (![seriesVoltage, inductorVoltage].every(Number.isFinite)) throw new Error("circuit numerical overflow");
        nextCrystals.set(i, { parallelCurrent, seriesCurrent, seriesVoltage, inductorVoltage });
        amperes = parallelCurrent + seriesCurrent;
      }
      const previous = this.state.elements[i]!, trapezoidal = !(e.flags & 2);
      if (e.kind === "capacitor") {
        if (e.type === "pc" && voltage < -e.params[4]!) throw new Error("capacitor exceeded max reverse voltage");
        const series = this.capacitorResistance[i]!, resistance = timeStep / ((trapezoidal ? 2 : 1) * e.params[0]!);
        amperes = (voltage - previous.voltage + (series - (trapezoidal ? resistance : 0)) * previous.current) / (resistance + series);
      }
      if (e.kind === "inductor") {
        const inductance = e.params[0]! / (e.params[3]! > 0 ? 1 + (previous.current / e.params[3]!) ** 2 : 1);
        amperes = previous.current + timeStep / ((trapezoidal ? 2 : 1) * inductance) * (voltage + (trapezoidal ? previous.voltage : 0));
      }
      if (e.kind === "battery" || e.kind === "ammeter" || e.kind === "wattmeter") amperes = solution[this.sourceIndices[i]!]!;
      let stateOfCharge: number | undefined;
      if (e.kind === "battery") {
        const battery = batteries.get(i)!, history = this.batteries.get(i)!;
        const voltage = battery.history + battery.resistance * amperes;
        const current = (voltage - history.voltage) / battery.capacitorResistance - history.current;
        stateOfCharge = Math.min(1, previous.stateOfCharge! - amperes * timeStep / (3600 * e.params[3]!));
        if (![voltage, current, stateOfCharge].every(Number.isFinite)) throw new Error("circuit numerical overflow");
        nextBatteries.set(i, { voltage, current });
      }
      if (e.kind === "current") amperes = this.initialCurrents[i]!;
      if (e.kind === "voltage" || e.kind === "rail" || e.kind === "sweep" || e.kind === "am-source" || e.kind === "fm-source") amperes = solution[this.sourceIndices[i]!]! * (e.kind === "voltage" || e.kind === "am-source" || e.kind === "fm-source" ? -1 : 1);
      if (outputDevice || e.kind === "logic-input") amperes = solution[this.sourceIndices[i]!]!;
      if (e.kind === "diode" || e.kind === "led") {
        const [a = -1, b = -1] = this.junctionNodes[i]!;
        amperes = this.junctionNodes[i] !== this.nodes[i]
          ? junction(voltageAt(a) - voltageAt(b), e, 0).current : junction(voltage, e).current;
        const capacitor = varactors.get(i);
        if (capacitor) {
          const current = capacitor.conductance * voltage + capacitor.source;
          nextVaractorCurrents.set(i, current); amperes += current;
        }
      }
      if (!Number.isFinite(amperes)) throw new Error("circuit numerical overflow");
      const channel = (e.kind === "mosfet" || e.kind === "jfet") ? fieldEffect(voltages, e) : undefined;
      const currents = e.kind === "triode" ? triode(voltages, e.params).currents : e.kind === "transistor" ? bipolar(voltages, e.params).currents
        : channel ? channel.currents : voltages.map(() => 0);
      if (e.kind === "triode") amperes = -currents[2]!;
      else if (e.kind === "transistor") {
        amperes = currents[1]!;
        if (e.type === "IGBT" && e.params[10]) {
          const previous = this.tailCharges.get(i)!, polarity = e.params[0]!;
          const charge = e.params[10]! * e.params[4]! / e.params[3]!
            * Math.max(0, Math.expm1(Math.min(80, polarity * (voltages[0]! - voltages[2]!) / .025865)));
          const current = 2 / timeStep * (charge - previous.charge) - previous.current;
          currents[0]! += polarity * current; currents[2]! -= polarity * current;
          nextTailCharges.set(i, { charge, current });
        }
      }
      else if (channel) {
        amperes = channel.current;
        if (e.kind === "mosfet") for (let pin = 1; pin < 3; pin++) {
          const previous = this.state.elements[i]!.voltages;
          const current = (e.params[pin + 6] ?? 0) / timeStep * (voltages[0]! - voltages[pin]! - previous[0]! + previous[pin]!);
          currents[0] = currents[0]! + current; currents[pin] = currents[pin]! - current;
        }
      }
      else if (e.kind === "triac") {
        amperes = (voltageAt(this.thyristorNodes[i]!) - voltages[1]!) / (digital[i] ? .01 : 1e6);
        const gate = (voltages[2]! - voltages[1]!) / e.params[2]!;
        currents[0] = amperes; currents[1] = -amperes - gate; currents[2] = gate;
      }
      else if (e.kind === "scr") {
        amperes = (voltageAt(this.thyristorNodes[i]!) - voltages[1]!) / scrResistances.get(i)!;
        const gate = (voltages[2]! - voltages[1]!) / e.params[2]!;
        currents[0] = amperes; currents[1] = -amperes - gate; currents[2] = gate;
      }
      else if (e.expression !== undefined || e.kind === "photocurrent") {
        const count = e.params[0]!, positive = count ? count : 1, negative = count ? count + 1 : 0;
        const current = e.kind === "controlled-voltage" ? solution[this.sourceIndices[i]!]! : -this.expressionValue(i, solution, timeStep).value;
        currents[positive] = current; currents[negative] = -current;
        if (e.kind === "photocurrent") { currents[0] = solution[this.sourceIndices[i]!]!; currents[1] = -currents[0]; }
        amperes = count ? 0 : -current;
      }
      else if (e.kind === "wattmeter") {
        currents[0] = -voltage * 1e-8; currents[1] = voltage * 1e-8;
        currents[2] = amperes; currents[3] = -amperes;
      }
      else if (e.kind === "gyrator") {
        currents[0] = (voltages[1]! - voltages[3]!) / e.params[0]!;
        currents[1] = -(voltages[0]! - voltages[2]!) / e.params[0]!;
        currents[2] = -currents[0]; currents[3] = -currents[1];
        amperes = currents[0];
      }
      else if (e.kind === "transmission-line") {
        if (Math.abs(voltages[0]!) > 1e-5 || Math.abs(voltages[1]!) > 1e-5)
          throw new Error("transmission line return terminals must be grounded");
        const line = this.transmissionLines.get(i)!;
        for (let port = 0; port < 2; port++) {
          currents[port + 2] = (voltages[port + 2]! - voltages[port]! - line.incoming[port]!) / e.params[1]!;
          currents[port] = -currents[port + 2]!;
        }
      }
      else if (e.kind === "relay") {
        const relay = relays.get(i)!;
        amperes = relay.conductance * (voltages.at(-2)! - voltages.at(-1)!) + relay.source;
        currents[currents.length - 2] = amperes; currents[currents.length - 1] = -amperes;
        for (let pole = 0; pole < e.params[0]!; pole++) for (let contact = 0; contact < 2; contact++) {
          const common = 3 * pole, post = common + 1 + contact;
          const branch = relay.contact === contact || relay.contact === 2 || !(e.flags & 16)
            ? (voltages[common]! - voltages[post]!) / e.params[relay.contact === contact ? 3 : 4]! : 0;
          currents[common] = currents[common]! + branch;
          currents[post] = -branch + (e.flags & 16 ? voltages[post]! / e.params[4]! : 0);
        }
      }
      else if (e.kind === "three-phase-motor") {
        const t = threePhaseMotors.get(i)!;
        const windingVoltages = [0, 2, 4].map(pin => voltages[pin]! - voltages[pin + 1]!);
        const common = t.common * windingVoltages.reduce((sum, v) => sum + v, 0);
        for (let winding = 0; winding < 3; winding++) {
          currents[2 * winding] = t.conductance * windingVoltages[winding]! + common + t.sources[winding]!;
          currents[2 * winding + 1] = -currents[2 * winding]!;
        }
        const sd = (2 * currents[0]! - currents[2]! - currents[4]!) / 3, sq = (currents[2]! - currents[4]!) / Math.sqrt(3);
        const d = (t.rd - t.m * sd) / t.c, q = (t.rq - t.m * sq) / t.c;
        if (![d, q, t.speed].every(Number.isFinite)) throw new Error("circuit numerical overflow");
        nextThreePhaseMotors.set(i, { d, q, speed: t.speed });
        amperes = -q;
        // The two-pole-pair motor has electrical speed 2/3 of this scaled state.
        const rotorAngle = (previous.rotorAngle! + t.speed / 3 * timeStep) % (2 * Math.PI);
        const windingCharges = [0, 1, 2].map(winding => previous.windingCharges![winding]! + currents[2 * winding]! * timeStep);
        if (![rotorAngle, ...windingCharges].every(Number.isFinite)) throw new Error("circuit numerical overflow");
        motor = { angularVelocity: t.speed / 3, rotorAngle, windingCharges };
      }
      else if (e.kind === "tapped-transformer") {
        const t = tappedTransformers.get(i)!;
        tappedWindings.forEach(([a, b], winding) => {
          const current = t.sources[winding]! + t.conductances[winding]!.reduce((sum, g, port) =>
            sum + g * (voltages[tappedWindings[port]![0]]! - voltages[tappedWindings[port]![1]]!), 0);
          currents[a] = currents[a]! + current; currents[b] = currents[b]! - current;
        });
      }
      else if (e.kind === "transformer") {
        const t = transformers.get(i)!, v1 = voltages[0]! - voltages[2]!, v2 = voltages[1]! - voltages[3]!;
        currents[0] = t.primary * v1 + t.mutual * v2 + t.source1;
        currents[1] = t.mutual * v1 + t.secondary * v2 + t.source2;
        currents[2] = -currents[0]; currents[3] = -currents[1];
      }
      else if (e.kind === "phase-comparator") currents[2] = solution[this.sourceIndices[i]!]!;
      else if (e.kind === "vco") {
        const k = this.sourceIndices[i]!;
        currents[1] = solution[k]!;
        currents[4] = solution[k + 1]!; currents[5] = solution[k + 2]!;
        currents[0] = -currents[4];
        currents[2] = (digital[i] ? 1 : -1) * (currents[4]! + currents[5]!) + (voltages[2]! - voltages[3]!) * 1e-6;
        currents[3] = -currents[2];
      }
      else if (e.kind === "current-conveyor") {
        currents[0] = solution[this.sourceIndices[i]!]!;
        currents[2] = e.params[0]! * currents[0]!;
      }
      else if (e.kind === "potentiometer") {
        currents[0] = (voltages[0]! - voltages[2]!) / (e.params[0]! * e.params[1]!);
        currents[1] = (voltages[1]! - voltages[2]!) / (e.params[0]! * (1 - e.params[1]!));
        currents[2] = -currents[0]! - currents[1]!;
      }
      else if (e.kind === "analog-switch") {
        const closed = !!digital[i];
        for (let pin = 1; pin < voltages.length - 1; pin++) {
          const current = (voltages[0]! - voltages[pin]!) / e.params[(pin === 1 ? closed : !closed) ? 0 : 1]!;
          currents[pin] = -current; currents[0] = currents[0]! + current;
        }
        amperes = -currents[e.type === "160" && !closed ? 2 : 1]!;
      }
      else if (e.kind === "logic-output" && e.flags & 4) currents[0] = voltages[0]! / 1e6;
      else if (e.kind === "norton") {
        const thermal = .05173, saturation = 1 / Math.expm1(.805904783 / thermal);
        currents[0] = saturation * Math.expm1(voltages[0]! / thermal);
        currents[1] = 2 * saturation * Math.sinh(voltages[1]! / thermal) + currents[0]!;
        currents[2] = solution[this.sourceIndices[i]!]!;
        amperes = 0;
      }
      else if (e.kind === "comparator") currents[2] = voltages[2]! * ((digital[i] ? .05 : 0) + 1e-10);
      else if (outputDevice) currents[currents.length - 1] = amperes;
      else if (e.kind === "timer") {
        const ground = voltages[7] ?? 0;
        const outputCurrent = voltages[5]! - (digital[i] ? voltages[3]! : ground);
        currents[0] = digital[i] ? 0 : (voltages[0]! - ground) * 0.1;
        const upper = (voltages[3]! - voltages[4]!) / 5000;
        const lower = (voltages[4]! - ground) / 10000;
        currents[3] = upper - (digital[i] ? outputCurrent : 0);
        currents[4] = lower - upper;
        currents[5] = outputCurrent;
        if (currents.length > 7) currents[7] = -lower - currents[0]! - (digital[i] ? 0 : outputCurrent);
      } else if (e.kind === "flip-flop") {
        const output = e.type !== "156" ? 1 : 3;
        currents[output] = solution[this.sourceIndices[i]!]!;
        currents[output + 1] = solution[this.sourceIndices[i]! + 1]!;
        amperes = e.type === "193" ? 0 : currents[output]! + currents[output + 1]!;
      } else if (e.kind === "rom" || e.kind === "sram") {
        const value = digital[i]!, enabled = value >= 0, addressBits = e.params[0]!, dataBits = e.params[1]!;
        for (let bit = 0; bit < dataBits; bit++) {
          const pin = addressBits + (e.kind === "sram" ? 2 : 1) + bit;
          const target = enabled && Math.floor(value / 2 ** (dataBits - 1 - bit)) % 2 ? 5 : 0;
          currents[pin] = (voltages[pin]! - target) * (enabled ? 1 : 1e-8);
        }
      } else if (e.kind === "led-matrix") {
        const columns = e.params[0]!;
        ledBrightness = [];
        for (let row = 0; row < e.params[1]!; row++) for (let column = 0; column < columns; column++) {
          const current = junction(voltages[columns + row]! - voltages[column]!, e).current;
          const brightness = Math.max(0, Math.min(1, 1 + .2 * Math.log(Math.max(0, current) / .01)));
          ledBrightness.push(Math.max(brightness, (this.state.elements[i]!.ledBrightness?.[row * columns + column] ?? 0) * Math.exp(-timeStep / .03)));
          currents[column] = currents[column]! - current;
          currents[columns + row] = currents[columns + row]! + current;
        }
      } else if (e.kind === "segment-display" && e.params[2] === 1) {
        for (let bit = 0; bit < voltages.length - 1; bit++) {
          currents[bit] = junction(voltages[bit]! - voltages.at(-1)!, e).current;
          currents[currents.length - 1] = currents.at(-1)! - currents[bit]!;
        }
        digital[i] = currents.slice(0, -1).reduce((mask, current, bit) => mask + (current > .01 * Math.exp(-5) ? 2 ** bit : 0), 0);
      } else if (e.kind === "bus-input") {
        for (let bit = 0; bit < e.params[0]!; bit++) currents[bit] = solution[this.sourceIndices[i]! + bit]!;
        amperes = -currents.reduce((sum, value) => sum + value, 0);
      } else if (e.kind === "dac") {
        currents[e.params[0]!] = solution[this.sourceIndices[i]!]!;
      } else if (e.kind === "adc") {
        for (let pin = 0; pin < e.params[0]!; pin++) currents[pin] = solution[this.sourceIndices[i]! + pin]!;
      } else if (e.kind === "multiplexer") {
        const lanes = e.params[1] === 2 ? e.params[2]! : 1;
        for (let bit = 0; bit < lanes; bit++) currents[currents.length - lanes + bit] = solution[this.sourceIndices[i]! + bit]!;
      } else if (e.kind === "demultiplexer") {
        for (let pin = 0; pin < 2 ** e.params[0]!; pin++) currents[pin] = solution[this.sourceIndices[i]! + pin]!;
      } else if (e.kind === "adder") {
        const bits = e.params[0]!;
        for (let bit = 0; bit <= bits; bit++) currents[e.type === "HalfAdder" ? bit : bit === bits ? 3 * bits + 1 : 2 * bits + bit] = solution[this.sourceIndices[i]! + bit]!;
      } else if (e.kind === "digital-comparator") {
        for (let pin = 0; pin < 3; pin++) currents[2 * e.params[0]! + pin] = solution[this.sourceIndices[i]! + pin]!;
      } else if (e.kind === "segment-decoder") {
        for (let pin = 0; pin < 7; pin++) currents[pin] = solution[this.sourceIndices[i]! + pin]!;
      } else if (e.kind === "custom-logic") {
        const model = e.customLogic!, state = customLogic.get(i)!;
        for (let output = 0; output < model.outputs.length; output++) {
          const pin = model.inputs.length + output;
          currents[pin] = model.triState ? (voltages[pin]! - (state.outputs[output] ? e.params[0]! : 0)) * (state.disabled[output] ? 1e-8 : 1000)
            : solution[this.sourceIndices[i]! + output]!;
        }
      } else if (e.kind === "sequence-generator") {
        currents[1] = solution[this.sourceIndices[i]!]!;
      } else if (e.kind === "shift-register") {
        if (e.type === "PisoShift") currents[2] = solution[this.sourceIndices[i]!]!;
        else for (let bit = 0; bit < e.params[0]!; bit++) currents[bit + 2] = solution[this.sourceIndices[i]! + bit]!;
      } else if (e.kind === "latch") {
        for (let bit = 0; bit < e.params[0]!; bit++) currents[e.params[0]! + bit] = solution[this.sourceIndices[i]! + bit]!;
      } else if (e.kind === "loadable-counter") {
        for (let bit = 0; bit < e.params[0]!; bit++) currents[bit] = solution[this.sourceIndices[i]! + bit]!;
        currents[2 * e.params[0]! + 3] = solution[this.sourceIndices[i]! + e.params[0]!]!;
      } else if (e.kind === "decade" || e.kind === "binary-counter") {
        for (let pin = 2; pin < e.params[0]! + 2; pin++) currents[pin] = solution[this.sourceIndices[i]! + pin - 2]!;
        amperes = e.kind === "binary-counter" && e.params[e.params[0]! + 3] === 2 ? 0 : currents.reduce((sum, value) => sum + value, 0);
      } else if (e.kind === "am-source" || e.kind === "fm-source") currents[0] = -amperes;
      else if (currents.length) {
        currents[0] = amperes; if (currents.length > 1) currents[1] = -amperes;
      }
      if (e.kind === "relay-contact" && !relayContacts.get(i)) amperes = 0;
      if (![amperes, ...currents].every(Number.isFinite)) throw new Error("circuit numerical overflow");
      const meter = wattmeters.get(i);
      if (meter) {
        const power = voltage * amperes;
        meter.sum += power; meter.cycleSum += power; meter.cycleSteps++;
        meter.minimum = Math.min(meter.minimum, power); meter.maximum = Math.max(meter.maximum, power);
        const mean = meter.sum / this.steps;
        // Public waveform controls identify a cumulative-mean crossing with
        // a 5% range band, refreshed at each rising crossing. Until a complete
        // cycle is available the display uses the cumulative mean.
        if (power < mean - meter.threshold) meter.above = false;
        else if (power > mean + meter.threshold && !meter.above) {
          if (meter.crossed) meter.average = meter.cycleSum / meter.cycleSteps;
          meter.above = true; meter.crossed = true;
          meter.cycleSum = 0; meter.cycleSteps = 0;
          meter.threshold = (meter.maximum - meter.minimum) * .05;
        }
        if (![power, meter.sum, meter.cycleSum, meter.threshold].every(Number.isFinite)) throw new Error("circuit numerical overflow");
      }
      return { voltage, current: amperes, voltages, currents, charge: 0, ...motor, ...memristors.get(i), ...lamps.get(i), ...fuses.get(i),
        ...(e.kind === "relay-coil" ? { relayPosition: relayCoils.get(i)!.position } : {}),
        ...(e.kind === "relay-contact" ? { relayPosition: relayContacts.get(i) ? 1 : 0 } : {}),
        ...(stateOfCharge === undefined ? {} : { stateOfCharge }),
        ...(meter ? { averagePower: meter.average ?? meter.sum / this.steps } : {}),
        ...(e.kind === "decimal-display" || e.kind === "segment-display" ? { displayValue: digital[i]! } : {}),
        ...(ledBrightness ? { ledBrightness } : {}),
        ...(e.kind === "relay" ? { relayPosition: relays.get(i)!.position } : {}) };
    });
    if (adaptive) {
      // Embedded trapezoidal/backward-Euler charge and flux defect. Standard
      // SPICE defaults: RELTOL=.001, VNTOL=1 uV, ABSTOL=1 pA, CHGTOL=10 fC.
      let ratio = 0;
      for (const [i, e] of this.solverCircuit.elements.entries()) {
        const before = this.state.elements[i]!, after = elements[i]!;
        if (e.kind === "capacitor") {
          const series = this.capacitorResistance[i]!;
          const oldVoltage = before.voltage - series * before.current;
          const newVoltage = after.voltage - series * after.current;
          const defect = timeStep * Math.abs(after.current - before.current) / 2;
          const scale = Math.max(1e-14, e.params[0]! * 1e-6)
            + .001 * e.params[0]! * Math.max(Math.abs(oldVoltage), Math.abs(newVoltage));
          ratio = Math.max(ratio, defect / scale);
          this.work += 18;
        } else if (e.kind === "inductor") {
          const defect = timeStep * Math.abs(after.voltage - before.voltage) / (2 * e.params[0]!);
          ratio = Math.max(ratio, defect / (1e-12 + .001 * Math.max(Math.abs(before.current), Math.abs(after.current))));
          this.work += 12;
        }
      }
      if (this.work > this.limits.maxWork) throw new Error("circuit work limit exceeded");
      // Respect the imported minimum. A converged floor step can still exceed
      // the error target; this is a bounded estimate, not an accuracy guarantee.
      if (ratio > 1 && timeStep / 2 >= (this.circuit.minimumTimeStep ?? 5e-11)) return 0;
    }
    this.wattmeters = wattmeters;
    connectorCurrents(this.solverCircuit, elements, this.terminalKeys, this.forest);
    for (let i = 0; i < elements.length; i++) {
      const unijunction = this.solverCircuit.elements[i]!.type === "Unijunction";
      const charge = this.state.elements[i]!.charge + (unijunction ? elements[i]!.currents[0]! : this.solverCircuit.elements[i]!.kind === "subcircuit" && ["dar", "402"].includes(this.solverCircuit.elements[i]!.type)
        ? elements[i]!.currents[this.solverCircuit.elements[i]!.type === "dar" ? 1 : 4]! : elements[i]!.current) * timeStep;
      if (!Number.isFinite(charge)) throw new Error("circuit numerical overflow");
      elements[i] = { ...elements[i]!, charge };
      if (unijunction || ["gyrator", "scr", "triac"].includes(this.solverCircuit.elements[i]!.kind) || this.solverCircuit.elements[i]!.expression !== undefined && this.solverCircuit.elements[i]!.params[0]) {
        const pin = this.solverCircuit.elements[i]!.expression !== undefined ? this.solverCircuit.elements[i]!.params[0]! : this.solverCircuit.elements[i]!.kind === "gyrator" ? 1 : 2;
        const secondaryCharge = (this.state.elements[i]!.secondaryCharge ?? 0) + elements[i]!.currents[pin]! * timeStep;
        if (!Number.isFinite(secondaryCharge)) throw new Error("circuit numerical overflow");
        elements[i] = { ...elements[i]!, secondaryCharge };
      }
    }
    this.tailCharges = nextTailCharges; this.threePhaseMotors = nextThreePhaseMotors;
    this.crystals = nextCrystals; this.varactorCurrents = nextVaractorCurrents; this.relays = relays; this.batteries = nextBatteries; this.relayCoils = relayCoils;
    for (const [i, line] of this.transmissionLines) {
      const voltages = elements[i]!.voltages;
      const left = 2 * (voltages[2]! - voltages[0]!) - line.incoming[0]!;
      const right = 2 * (voltages[3]! - voltages[1]!) - line.incoming[1]!;
      if (!Number.isFinite(left) || !Number.isFinite(right)) throw new Error("circuit numerical overflow");
      line.samples.push({ time: this.transmissionTime,
        left, right });
      this.delaySamples++;
      const wave = (target: number, left: boolean): number => {
        let low = line.head, high = line.samples.length;
        const roundoff = Number.EPSILON * Math.max(this.transmissionTime, line.delay) * 8;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (line.samples[middle]!.time <= target + roundoff) low = middle + 1;
          else high = middle;
        }
        return low > line.head ? line.samples[low - 1]![left ? "left" : "right"] : line.incoming[left ? 1 : 0]!;
      };
      elements[i] = { ...elements[i]!, voltageProfile: Array.from({ length: 33 }, (_, position) =>
        (wave(this.transmissionTime - line.delay * position / 32, true)
          + wave(this.transmissionTime - line.delay * (1 - position / 32), false)) / 2) };
    }
    for (const [i, value] of expressionOutputs) this.expressionOutputs.set(i, value);
    this.transmissionTime += timeStep / this.solverCircuit.timeStep;
    for (const [i, sweep] of this.sweeps) {
      const e = this.solverCircuit.elements[i]!, [min, max, , duration] = e.params as readonly [number, number, number, number];
      // Integrate phase using the current frequency, then move to the next
      // sweep sample. Reversals retain their endpoint sample and phase.
      sweep.phase += 2 * Math.PI * sweep.frequency * timeStep;
      const multiplier = (max / min) ** (timeStep / duration);
      sweep.frequency = e.flags & 1 ? sweep.frequency * (sweep.direction > 0 ? multiplier : 1 / multiplier)
        : sweep.frequency + sweep.direction * (max - min) * timeStep / duration;
      if (sweep.frequency > max) {
        if (e.flags & 2) sweep.direction = -1;
        else sweep.frequency = min;
      } else if (sweep.frequency < min) sweep.direction = 1;
      if (![sweep.phase, sweep.frequency].every(Number.isFinite)) throw new Error("circuit numerical overflow");
    }
    // White noise is held through every nonlinear solve, then renewed once
    // for the next interval. A local seed makes reset and exported previews
    // reproducible without correlating different source elements.
    for (const i of this.noise.keys()) {
      let random = this.noiseRandom;
      random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
      this.noiseRandom = random;
      const e = this.solverCircuit.elements[i]!;
      this.noise.set(i, e.params[3]! + e.params[2]! * ((random >>> 0) / 0x80000000 - 1));
    }
    for (const [i, cycles] of fmCycles) this.fmPhases.set(i, { cycles, time: this.state.time });
    // Prepare the next antenna sample only after the complete electrical solve.
    for (const [i, phase] of this.antennaPhases)
      this.antennaPhases.set(i, phase + 2 * Math.PI * timeStep * (2200 + 100 * Math.sin(2 * Math.PI * 13 * time)));
    this.scrResistances = scrResistances;
    this.solution = solution;
    this.digital = digital;
    this.gateDelays = gateDelays;
    this.parallelLoads = parallelLoads;
    this.customLogic = customLogic;
    if (this.steps === 1) for (const [i, previous] of parallelLoads)
      parallelLoads.set(i, { ...previous, high: voltageAt(this.nodes[i]![0]!) > 2.5 });
    this.clockHigh = this.nodes.map((pins, i) => {
      const e = this.solverCircuit.elements[i]!;
      if (e.kind === "sequence-generator") return clockHigh[i]!;
      if (e.kind !== "flip-flop" && e.kind !== "loadable-counter" && e.kind !== "binary-counter" && e.kind !== "decade" && e.kind !== "latch" && e.kind !== "shift-register") return voltageAt(pins[0] ?? -1) > 2.5;
      const clock = e.kind === "loadable-counter" ? 2 * e.params[0]! : e.kind === "shift-register" ? 1 : e.kind === "latch" ? 2 * e.params[0]! : e.kind === "binary-counter" || e.kind === "decade" ? 0 : e.type !== "156" ? 3 : 1;
      return this.steps === 1 ? voltageAt(pins[clock]!) > 2.5 : clockHigh[i]!;
    });
    this.scopeHistory.record({ time, elements }, this.state.time, timeStep);
    this.state = { time, elements };
    return iterations;
  }

  advance(duration: number): CircuitState {
    if (!Number.isFinite(duration) || duration < 0) throw new Error("invalid simulation duration");
    const timeStep = this.solverCircuit.timeStep, intervals = duration / timeStep;
    const roundoff = Number.EPSILON * Math.max(intervals, 1) * 4;
    const count = duration === 0 ? 0 : Math.max(1, Math.ceil(intervals - 1e-10));
    if (count > this.limits.maxSteps - this.steps) throw new Error("circuit step limit exceeded");
    const end = this.state.time + duration;
    const clockRoundoff = Number.EPSILON * Math.max(Math.abs(end), timeStep) * 4;
    // Full steps and adaptive halvings are exact in interval units. Accumulating
    // the public clock in seconds can otherwise invent an extra final solve.
    for (let elapsed = 0; elapsed < intervals;) {
      const remaining = intervals - elapsed;
      if (elapsed > 0 && (remaining <= roundoff || this.state.time === end)) break;
      // Also accept endpoints obtained by subtracting public snapshot clocks.
      // Their accumulated rounding must not shorten the last full step.
      const fullStep = remaining >= 1 - roundoff || end - this.state.time >= timeStep - clockRoundoff;
      elapsed += this.integrate(fullStep ? timeStep : remaining * timeStep) / timeStep;
    }
    return this.snapshot();
  }
}
