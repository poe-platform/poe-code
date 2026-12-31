import type { CircuitExpression } from "./expression.js";
export type Point = readonly [number, number];
export type ElementKind = "three-phase-motor" | "dc-motor" | "relay-coil" | "relay-contact" | "battery" | "photocurrent" | "subcircuit" | "controlled-voltage" | "controlled-current" | "wire" | "ground" | "resistor" | "lamp" | "fuse" | "memristor" | "potentiometer" | "current-conveyor" | "gyrator" | "relay" | "capacitor" | "inductor" | "transformer" | "tapped-transformer" | "transmission-line" | "crystal" |
  "voltage" | "rail" | "sweep" | "am-source" | "fm-source" | "current" | "ammeter" | "wattmeter" | "spark-gap" | "diac" | "analog-switch" | "switch" | "probe" | "audio-output" | "text" | "box" | "line" | "scope" | "label" | "diode" | "led" | "opamp" | "comparator" | "norton" |
  "custom-logic" | "sequence-generator" | "instruction-display" | "adder" | "bus-input" | "bus-splitter" | "digital-comparator" | "logic-input" | "logic-output" | "decimal-display" | "led-matrix" | "segment-display" | "segment-decoder" | "rom" | "sram" | "adc" | "dac" | "multiplexer" | "demultiplexer" | "loadable-counter" | "binary-counter" | "latch" | "shift-register" | "vco" | "phase-comparator" | "inverter" | "schmitt" | "and" | "nand" | "or" | "nor" | "xor" | "xnor" | "flip-flop" | "timer" | "decade" | "transistor" | "mosfet" | "jfet" | "triode" | "scr" | "triac";

export interface SubcircuitPort {
  readonly label: string;
  readonly node: number;
  readonly side: number;
  readonly position: number;
}

export interface CircuitElement {
  readonly kind: ElementKind;
  readonly type: string;
  readonly start: Point;
  readonly end: Point;
  readonly flags: number;
  readonly params: readonly number[];
  /** Forward LED current at full display brightness. */
  readonly maxBrightnessCurrent?: number;
  readonly label: string;
  readonly line: number;
  readonly expression?: CircuitExpression;
  readonly customLogic?: {
    readonly inputs: readonly string[];
    readonly outputs: readonly string[];
    readonly rules: readonly (readonly [string, string])[];
    readonly triState: boolean;
  };
  /** Explicit local electrical nodes inside a subcircuit model. */
  readonly localNodes?: readonly number[];
  readonly subcircuit?: {
    readonly width: number;
    readonly height: number;
    readonly ports: readonly SubcircuitPort[];
    readonly circuit: Circuit;
  };
}
export interface ScopePlot {
  readonly element: number;
  readonly value: number;
  readonly scale: number;
  readonly flags: number;
  readonly manualScale?: number;
  readonly position?: number;
}
export interface CircuitScope {
  /** Non-electrical scope component whose coordinates place this plot. */
  readonly embeddedElement?: number;
  readonly element: number;
  readonly speed: number;
  readonly flags: number;
  readonly position: number;
  readonly label: string;
  readonly plots: readonly ScopePlot[];
  /** Plot indices for X, Y, brightness, red, green and blue. */
  readonly xy?: readonly number[];
}
export interface Circuit {
  readonly elements: readonly CircuitElement[];
  readonly timeStep: number;
  /** Smallest permitted adaptive timestep; circuit flag 64 enables retries. */
  readonly minimumTimeStep?: number;
  readonly flags?: number;
  readonly scopes?: readonly CircuitScope[];
}
export interface CircuitLimits {
  readonly maxInputBytes: number;
  readonly maxElements: number;
  readonly maxNodes: number;
  readonly maxSteps: number;
  readonly maxDelaySamples: number;
  readonly maxScopeSamples: number;
  readonly maxIterations: number;
  readonly maxMatrixSize: number;
  readonly maxWork: number;
  readonly maxOutputBytes: number;
}
export const defaultCircuitLimits: CircuitLimits = Object.freeze({
  maxInputBytes: 1_048_576,
  maxElements: 1024,
  maxNodes: 256,
  maxSteps: 200_000,
  maxDelaySamples: 200_000,
  maxScopeSamples: 200_000,
  maxIterations: 1000,
  maxMatrixSize: 384,
  maxWork: 500_000_000,
  maxOutputBytes: 16_777_216
});
export function circuitLimits(options: Partial<CircuitLimits> = {}): CircuitLimits {
  const limits = { ...defaultCircuitLimits, ...options };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid circuit limit: ${key}`);
  }
  return limits;
}
export interface ElementState {
  /** Start minus end voltage; a rail is measured against ground. */
  readonly voltage: number;
  /** Conventional branch current; transistors report collector/drain current. */
  readonly current: number;
  readonly voltages: readonly number[];
  /** Current entering each physical terminal, in elementPins order. */
  readonly currents: readonly number[];
  /** Transmission-line voltage along the signal conductor, from start to end. */
  readonly voltageProfile?: readonly number[];
  /** Lamp, memristor or fuse resistance used for this interval. */
  readonly resistance?: number;
  readonly dopedWidth?: number;
  /** Wattmeter mean power, using complete detected cycles after startup. */
  readonly averagePower?: number;
  /** Lamp filament temperature in kelvin after the thermal update. */
  readonly temperature?: number;
  /** Motor shaft speed in radians per second and displayed rotor angle. */
  readonly angularVelocity?: number;
  readonly rotorAngle?: number;
  /** Charge through each three-phase motor winding, from its first terminal. */
  readonly windingCharges?: readonly number[];
  /** Battery charge fraction after the completed interval; depletion may be negative. */
  readonly stateOfCharge?: number;
  /** Row-major LED matrix intensity, including simulated 30 ms persistence. */
  readonly ledBrightness?: readonly number[];
  /** Fuse accumulated I²t and permanent open state. */
  readonly fuseHeat?: number;
  readonly fuseBlown?: boolean;
  /** Logic display value sampled before the last solve. */
  readonly displayValue?: number;
  /** Relay arm travel from the normally closed (0) to normally open (1) contact. */
  readonly relayPosition?: number;
  /** Integrated conventional charge, used to animate current continuously. */
  readonly charge: number;
  /** Integrated current entering the gyrator's second port. */
  readonly secondaryCharge?: number;
}
export interface CircuitState {
  readonly time: number;
  readonly elements: readonly ElementState[];
  readonly scopes?: readonly ScopeState[];
}
export interface ScopeValues {
  /** Arithmetic bucket means retained for spectrum plots. */
  readonly average?: readonly number[];
  readonly minimum: readonly number[];
  readonly maximum: readonly number[];
  readonly values: readonly number[];
}
export interface ScopeSample extends ScopeValues {
  readonly start: number;
  readonly time: number;
  /** AC-coupled values for 256, 512 and 1024-bucket display buffers. */
  readonly coupled?: Readonly<Record<number, ScopeValues>>;
}
export interface ScopeState {
  /** Up to 1024 time buckets, or 16384 XY vertices with nearly collinear intervals coalesced. */
  readonly samples: readonly ScopeSample[];
  /** The last sample is an unfinished time bucket, retained for inspection. */
  readonly pending?: boolean;
}
