# Circuit engine

Turn Falstad legacy text and XML circuits into electrical measurements and SVG diagrams.
The engine runs entirely in JavaScript, without network access, native processes,
or browser globals. Light and dark diagrams use the same slate/blue palette as
the repository's visualization tools.

```ts
import { parseCircuit, CircuitSimulation, renderCircuit } from "safe-bash-circuit-engine";

const circuit = parseCircuit(`
R 0 0 -32 0 0 0 40 5 0
r 0 0 100 0 0 1000
c 100 0 100 80 0 0.000001 0
g 100 80 100 96 0
`);
const simulation = new CircuitSimulation(circuit);
const state = simulation.advance(0.001);
const svg = renderCircuit(circuit, state, { theme: "dark" });
```

| API | Result |
| --- | --- |
| `parseCircuit(text, limits?)` | Circuit geometry, component parameters, initial conditions, maximum/minimum timesteps and saved scope definitions |
| `new CircuitSimulation(circuit, limits?)` | Independent electrical simulation |
| `step(timeStep?)` / `advance(seconds)` | A snapshot with time, terminal voltages/currents, branch voltage/current, integrated charge and bounded scope history |
| `snapshot()` / `reset()` | Read a copy of state or restore initial conditions |
| `renderCircuit(circuit, state, { theme?, limits?, drawingStyle? })` | Standalone, escaped SVG |

`drawingStyle` accepts `{ readonly styleSvg: (svg: string) => string }`. It receives
the complete escaped SVG once; omitting it preserves the original output. Styled
output must also fit `maxOutputBytes`.

Capacitors start at their saved voltage (`vd` in XML). `reset()` clears their
integration history and restores the configured reset voltage (`iv` in XML,
the token after saved voltage in legacy text), defaulting to 0.001 V when omitted.
Ideal capacitors across a pure short remain discharged after import and reset;
explicit series resistance preserves the corresponding stored voltage.

Circuits with adaptive timestep flag `64` retry difficult steps at smaller intervals,
preserving stored charge and flux from the last accepted step. Capacitor and inductor
error estimates also refine intervals, respecting the imported minimum (`mts` in XML),
then recover the original timestep as the circuit settles. The minimum can prevent
further refinement even when an error estimate exceeds its target. Failed attempts
consume the work budget. Replay remains deterministic: browser redraw timing does
not change the electrical timestep.

Supported records: wires (`w`), 1–32 bit bus inputs (XML `<bli>`) and bidirectional splitters (XML `<bs>`), including grouped outputs, compact taps, rotated/mirrored terminals, named bus connections and independent analog lane voltages, grounds (`g`), resistors (`r`), thermistors (XML `<ThermistorNTC>` with the saved temperature and two-point resistance curve), memristors (`m`), spark gaps (`187`, XML `<SparkGap>`), DIACs (`203`, XML `<Diac>`) with bidirectional breakdown and holding-current latching, fuses (XML `<Fuse>`) with saved I²t heat, cooling and permanent trips, capacitors (`c`),
linear and saturating inductors (`l`, XML `<l isat="…">`) with saved and reset currents, linear and saturating transformers (`T`) and center-tapped transformers (`169`, XML `<tt>`), transmission lines (`171`, XML `<tl>`), three-terminal potentiometers (`174`), current conveyors (`179`, XML `<CC2>`), gyrators (XML `<Gyrator>`), voltage/current sources (`v`, `R`, `i`), amplified antenna sources (`A`) with three AM stations and an FM signal, white-noise sources (`n`, voltage waveform `6`), AM/FM sources (`200`/`201`, XML `<AM>`/`<FM>`), variable rails (`172`), frequency sweeps (`170`, XML `<sw>`), switches (`s`, `S`), analog switches (`159`, `160`, XML `<as>`, `<as2>`), probes
(`O`, `p`), ammeters (`370`, XML `<Ammeter>`), four-terminal wattmeters (XML `<WattmeterTrue>`), audio-output markers (`211`, XML `<aout>`), text (`x`), decorative boxes (`b`) and decorative lines (`423`, XML `<Line>`), silicon and BAT85 Schottky diodes (`d`), Zener diodes (`z`), tunnel diodes (`175`, XML `<TunnelDiode>`), varactors (`176`, XML `<Varactor>`) with saved charge and voltage-dependent capacitance, LEDs (`162`), op-amps (`a`), open-collector comparators (XML `<Comparator>`), logic
binary/ternary inputs and outputs (`L`, `M`), inverters (`I`), Schmitt triggers (`182`, `183`, XML `<Schmitt>`, `<InvertingSchmitt>`), AND/NAND/OR/NOR/XOR (`150`–`154`), XNOR (XML `<Xnor>`), digital multiplexers/demultiplexers (`184`/`185`, XML `<mux>`/`<dmux>`), analog/digital converters (`166`/`167`, XML `<DAC>`/`<ADC>`), read-only memories (XML `<ROM>`), D/JK/T flip-flops (`155`, `156`, `193`, XML `<DFlipFlop>`, `<JKFlipFlop>`, `<TFlipFlop>`),
custom logic (`!`/`208`, XML `<clm>`/`<cl>`) with ordered truth tables, edge-triggered rules, stored output bits, high-impedance loads and rotated/mirrored labeled pins; sequence generators (XML `<SeqGen>`) with LSB-first 32-bit pattern words, repeating or one-shot playback, configurable high voltage, and rotated/mirrored pins, phase comparators (`161`, XML `<PhaseComp>`), voltage-controlled oscillators (`158`, XML `<VCO>`), 555 timers (`165`, XML `<Timer>`), ring counters (`163`, XML `<RingCounter>`), binary counters (`164`, XML `<ctr>`), loadable counters (XML `<ctr2>`), data latches (`168`, XML `<Latch>`), serial/parallel shift registers (XML `<SipoShift>`, `<PisoShift>`), decimal/hexadecimal/octal displays (`419`, XML `<dd>`), bus instruction displays (XML `<ins>`), LED matrices (`405`, XML `<LEDArray>`) with diode row/column loads, mirrored/rotated pixels and simulated display persistence, seven-segment displays (`157`, XML `<ssd>`, optional decimal point) and hexadecimal decoders (XML `<SevenSegDecoder>`), optocouplers (XML `<Optocoupler>`) with CTR scaling, saved output-transistor bias and mirrored terminals, operational transconductance amplifiers (`402`, XML `<OTA>`) with differential inputs, linearization bias, current control and configurable supply rails, unijunction transistors (XML `<Unijunction>`) with saved internal capacitor bias, adaptive stepping and mirrored emitter/base terminals, Darlington pairs (XML `<dar>`) with NPN/PNP polarity, saved bias, configurable transistor gains and collector-current animation, bipolar transistors (`t`, custom `32`/XML `<tm>` models with Early effect, saturation current, emission coefficients and reverse gain), MOSFETs (`f`, XML `<mm>` models with gate-source/gate-drain capacitance when body diodes are disabled), IGBTs (XML `<IGBT>`) with tail charge, gate capacitance and optional antiparallel diode, JFETs (`j`), and triode vacuum tubes (`173`, XML `<Triode>`) with saved amplification/perveance coefficients, grid conduction and mirrored electrodes, legacy SCRs (`177`, XML `<SCR f="0">`/`<SCR f="1">`) with gate triggering and holding-current latching, legacy TRIACs (`206`, XML `<Triac f="0">`/`<Triac f="1">`) with bidirectional gate triggering and holding-current latching, plus incandescent lamps (`181`, XML `<Lamp>`) with filament resistance, heating/cooling, glow and resistance scopes. Center-tapped transformers retain all three winding currents, mutual coupling, rotated/mirrored terminals, and trapezoidal or backward-Euler integration. Optocouplers support the default input diode and nonnegative CTR; custom diode models are explicitly rejected. The newer smoothed SCR and TRIAC models (flag `2`, including XML imports with omitted flags) are explicitly unsupported. UJT startup and loaded DC behavior are validated against public controls; relaxation oscillator phase and trough accuracy depend on the imported timestep limits. Header timestep and saved
capacitor voltage/inductor current are respected, along with the saved hide-values
setting for dense schematics. Legacy decimal character codes (such as `82` for `R`,
`118` for `v`, and `38` for adjustment records) are accepted. Wires retain their requested current and voltage labels. Saved waveform, XY and FFT scope definitions are available in `circuit.scopes`, including channels, scales, labels and panel positions. Snapshots retain unfinished time buckets and mark their scope with `pending: true`. Time-domain plots render saved voltage, current, resistance and power traces, with completed, peak-preserving sampling buckets, shared scales, manual ranges and panel positions. AC-coupled traces remove DC using a running mean that follows the saved sampling speed and display width. XY plots show voltage/current curves and selected channel pairs, with independent automatic axes, saved manual scales and a moving endpoint. Every electrical interval contributes to the trajectory; nearly collinear vertices are coalesced within 0.01% of the observed axis ranges, preserving turns and extrema. XY histories retain up to 16,384 vertices, then discard the oldest. XY plots also preserve brightness blanking and RGB modulation: brightness uses the magnitude of a 0–5 V signal as opacity; each color channel maps 0–5 V to its intensity. Color transitions are retained, and color plots use a dark display surface in both themes. Spectrum plots show the first saved channel using averaged samples and a sine-windowed FFT, with a linear frequency axis up to Nyquist. Linear magnitude and an 80 dB relative logarithmic range are supported, alongside time traces when requested. Saved RMS and duty-cycle flags show readings over complete cycles in the visible sampled history; power scopes show mean power. Readings wait for complete cycles and use AC-coupled values when selected. Saved frequency readings use interpolated, hysteresis-filtered crossings on the scope clock and remain hidden until a complete period is available or when periods vary by more than 5%. Embedded scopes (`403`, XML `<Scope>`) draw time, XY and spectrum plots inside their saved rectangle without adding electrical terminals or bottom panels. Reversed bounds are normalized; zero-size plots remain hidden. Snapshots retain up to 1,024 buckets per time-domain scope; `maxScopeSamples` bounds the total retained channel samples (200,000 by default). AC scopes retain the raw measurements plus filtered values for 256-, 512- and 1,024-bucket display windows, and charge all four histories to the memory and work limits. Spectrum scopes also retain bucket means and charge that additional storage and work. Slider and viewport records are ignored. Probes preserve their saved voltage-label and voltmeter display settings. XML voltmeters also retain their labels and finite input resistance; zero or omitted resistance leaves the circuit unloaded. Ammeters preserve signed instantaneous current, zero voltage drop, arrow/circle symbols and XML labels. Wattmeters preserve their 100 MΩ voltage input, zero-drop current path, signed instantaneous power and mean power over detected cycles, including startup averaging. RMS meter statistics are not yet supported. SRAMs support shared or separate data pins, individual pins or buses, active-low write/output enables, loaded outputs, and small, mirrored or rotated layouts. Writes and memory retained across reset follow the simulated terminal voltages. SRAM addresses use signed 32-bit keys in saved memory; address and data buses support 1–32 bits. ROMs preserve sparse address/value data, signed 32-bit words and decimal address keys, individual or bundled bus pins, small/mirrored/rotated bus layouts, and active-low output enable with loaded outputs. The hexadecimal flag (`4`) applies to both address and data text. Address and data buses support 1–32 bits. Converters support 1–31 bits, a separate reference-voltage input, and loaded outputs. ADCs sample once per timestep, floor and clamp the input code; DACs scale the selected digital code by the reference voltage. Digital comparators (XML `<dcmp>`) compare unsigned 1–32 bit words through individual pins or bus inputs (`bo="2"`), preserve saved outputs, and sample the completed simulation interval. Multiplexers support single-bit digital channels and 1–32 bit bus channels (XML `im="2"`, `dw`), with small, mirrored and rotated bus symbols. Bus outputs sample the completed interval, including under nonlinear loads. Demultiplexers support inactive-high outputs. Analog channels, bus selectors and strobe modes are not yet supported. Seven-segment displays support logic-level inputs and common-cathode diode drive, with current-dependent brightness, optional decimal points, and small, mirrored or rotated layouts. Common-anode and 14/16-segment modes are not yet supported. Audio-output markers expose their input voltage without drawing current; duration, sample rate and output label are retained. Audio playback is not part of the SVG preview. Unknown components fail with their line number.

XML `<cir>` documents also support these basic components, potentiometers (`pt`), diodes, LEDs, bipolar transistors, op-amps
and logic gates (such as `<Nand>`). Norton amplifiers (`<nor>`) preserve their current-mirroring diode inputs, 0–12 V output, saved internal amplifier bias, and rotated or mirrored terminals. Labeled nodes (`207`, XML `<ln>`) connect distant
terminals with exactly matching names, including case and whitespace. Names
starting with `/` display an active-low overbar. Saved states, explicit source phase and
op-amp gain are preserved. XML ICs and additional electrical models are still
unsupported; unknown components or electrical attributes produce errors.
DTD declarations are rejected and XML parsing is bounded by resource limits.
Controlled voltage/current sources (`212`/`213`, XML `<VCVS>`/`<VCCS>`, `<cv>`/`<ci>`) support bounded arithmetic expressions, `abs`, `sin`, `cos`, `step`, `clamp`, and `pwl`. Chip inputs use `a`, `b`, and subsequent letters; named voltage probes and ammeters use `v(name)`/`i(name)`, with `dvdt(name)`/`didt(name)` for derivatives. `t`, `timestep`, and `lastoutput` support ramps and discrete integration. Expressions never execute JavaScript. Unknown names and unsupported syntax produce errors.

XML batteries preserve their chemistry or custom charge-voltage curve, series resistance, RC polarization, capacity and saved charge. Reset restores the configured initial charge and clears polarization. Charge is capped at 100%; depleted cells extend the measured voltage curve below zero charge. Voltage and charge labels follow the saved display flags.

XML voltage sources and rails support internal series resistance (`ir`), including voltage drop under load and finite current between parallel supplies. Their labels retain the specified voltage.
Noise sources start at zero, then hold one uniform sample per timestep between bias minus amplitude and bias plus amplitude. Reset reproduces the local noise sequence.
Variable rails retain the saved slider setting at its original resolution;
the preview does not add editing controls. Logic inputs preserve custom high/low
voltages; outputs respect thresholds and H/L or numeric labels. Changeover switches preserve the saved
contact, including multiple throws and an optional center-off position. Analog switches
preserve on/off resistance, control threshold, inversion and flipped terminal layout.
Their control pin draws no current. Terminal currents include off-contact leakage;
the scalar current reports the selected contact. Switch controls start at zero before the first electrical solve, even when a connected gate has a saved high output. Switches then use the current solver
estimate without requesting additional iterations, as in Falstad. The drawn arm
follows the displayed control; measurements retain the contact used by that step.
Analog-switch flag `2` is not yet supported.
Open-collector comparators preserve input polarity, saved amplifier bias, propagation and output loading. Multiple outputs can share a pull-up resistor, as in a window comparator.
Schmitt triggers preserve hysteresis thresholds, output rails and slew rate; their inputs draw no current.

Current conveyors preserve X/Y/Z pin order, small symbols and horizontal/vertical
flips. X follows the voltage at the high-impedance Y input; Z copies X terminal
current with the saved signed gain.

Separate labeled relay coils and contacts (`425`/`426`, XML `<RelayCoil>`/`<RelayContact>`) support normal, on-delay, off-delay and latching operation, filtered pickup/dropout thresholds, saved states and linked normally closed contacts. Reset clears coil current while retaining the mechanical state and pending timer. Separate set/reset coils are not yet supported.

Three-phase induction motors (`427`, XML `<ThreePhaseMotor>`) couple three stator windings to rotor currents and mechanical inertia/friction. All six terminals remain electrically distinct; their U/V/W labels and current dots follow the winding connections. Shaft rotation uses the solved speed; Reset clears winding histories while retaining the displayed angle.

DC motors (XML `<DCMotor>`) simulate armature resistance and inductance, torque, back EMF, inertia and friction. The rotor animates with shaft speed and the display gear ratio; reversed drive reverses rotation. Snapshots expose `angularVelocity` in radians per second and `rotorAngle` in radians. Reset stops the motor while preserving its displayed angle.

Relays preserve coil inductance/resistance, saved current and contact position,
independent poles, pickup/dropout hysteresis, mechanical travel time and optional
output pull-downs. Their moving contacts and coil current are visible in the
schematic. Legacy `178` and XML `<rl>`/`<rlm>` support 1–16 poles and coil styles
0/1; zero switching time and other coil styles are not yet supported. Relay coils
always use backward Euler; flag `2` controls the enclosure, not integration.

Transformers preserve both winding currents, coupling, turns ratio, reversed
secondary polarity and saved winding height, including XML imports. Trapezoidal
and backward-Euler integration are supported, including core saturation with fixed
leakage inductance. Reset clears winding currents. Rotated transformer symbols
are not yet supported.

Transmission lines preserve impedance, travel delay and reflections at both ends.
The signal conductor shows the traveling voltage profile; all four terminal
currents are available in snapshots. Return terminals must be grounded, and the
delay must cover at least one circuit timestep. Delays round down to whole
circuit intervals. The shared `maxDelaySamples` limit also bounds each sequence generator’s bit count. It bounds stored wave history
across all lines (200,000 samples by default). Horizontal and vertical lines are
supported; diagonal lines and nonzero flags are rejected.

Memristors preserve on/off resistance, doped width, device width and ion mobility
in legacy and XML circuits. Current advances the doped boundary between its two
physical limits; reversing current reverses its motion. Snapshots expose the
resistance used for the step and the updated doped width. Diagrams show both the
changing resistance and the doped portion of the device.

D and JK flip-flops preserve saved outputs, clock polarity, asynchronous reset
and D set inputs, including active-low controls and mirrored/small symbols.
T flip-flops toggle on rising clocks when T is high, preserve saved outputs, and support active-high set/reset with reset taking priority.
Full and half adders support loaded sum/carry outputs and mirrored, rotated, or small symbols. Full adders accept 1–32-bit inputs through individual terminals or bundled buses (XML `bo="2"`).
XML logic gates support propagation delay (`pd`, in seconds); pulses shorter than the delay are suppressed.
Serial/parallel shift registers support 1–32 bits, saved words and output state, loaded outputs, small symbols, mirrors and rotation. Serial-in registers shift on rising clocks. Parallel-in registers support edge-triggered load, serial input, and active-low parallel load on a rising clock. Independent load and clock edges in the same interval load first, then shift.
Loadable counters support individual or bundled input/output pins, active-low asynchronous clear, synchronous load, two count enables, and carry output. Saved outputs, modulus, and small/mirrored/rotated layouts are retained.
XML counters support bundled bus outputs (`bo="2"`), including mirrored, small, and rotated symbols.
Data latches support 1–32 bits, rising-edge or transparent-high loading, active-high reset, saved outputs, and mirrored/small symbols. XML bus latches (`bo="2"`) also support rotated symbols and independent lanes on their input and output buses. Reset takes priority over load.
Their inputs are sampled once per timestep, preserving feedback pulse timing
when analog devices need additional solver iterations.

JFETs preserve N/P polarity, mirrored terminals and saved channel parameters in
text and XML. Their gate-to-source junction includes reverse leakage and forward
conduction. XML imports support the `default-jfet` model.

The solver uses modified nodal analysis, partial pivoting, damped Newton
iterations for nonlinear devices, and trapezoidal integration from the imported
state. Capacitor current and inductor voltage histories start at zero, as in Falstad.
Snapshot time counts completed integration intervals; time-varying sources are
sampled at the start of each interval, including time zero after import/reset.
Square waves honor their duty setting and include the exact falling-edge boundary;
pulse sources stay high for one radian of each cycle (about 15.9%), with the falling edge excluded. Negative phases wrap into the cycle.
Passive component flag `2` selects backward Euler. Capacitors support series
resistance (`sr` in XML, flag `4` in legacy records) and retain the saved internal
capacitor voltage. XML polarized capacitors (`<pc>`) show their positive terminal
and stop simulation when their terminal voltage exceeds the saved reverse limit
(`mv`, default 1 V). XML crystals (`<cr>`) use a parallel capacitor
and a series RLC branch, restore their nested saved state, and show the resonance
frequency when requested. Their internal network uses trapezoidal integration
and the observed additional 1 Ω series loss. Ideal capacitor/voltage-source loops receive 0.1 Ω of series
resistance, matching Falstad's automatic loop handling. Sweeps support linear or
logarithmic frequency ramps, repeating or bidirectional, with continuous phase. Diodes
use Shockley's equation. Diode and LED junction iterations stop within 10 mV,
matching measured Falstad transients; instantaneous physical currents can retain
a small Kirchhoff residual before settling. Zener diodes include reverse breakdown at the saved
voltage and a bent-cathode symbol. XML `default-zener` and custom `<dm>` Zener
models preserve saturation current, ideality, breakdown voltage and series
resistance. Unsupported model parameters produce errors. Modern `default-led` LEDs include their series resistance,
ideality and saturation current. LED brightness follows forward current on the imported logarithmic scale and respects the saved full-brightness current (`mbc` in XML). XML LEDs without a model use this modern default;
legacy records retain `old-default-led` behavior. Op-amps use finite gain and output rails. Saved differential input bias selects their initial feedback state. Oscillator playback uses reproducible convergence choices, restarted by Reset and independent of electrical noise sources. Live Falstad can choose different switching paths between identical imports.
NPN/PNP transistors use the default Ebers–Moll model with configurable forward
beta, including cutoff, reverse operation and saturation. Terminal measurements
are ordered base, collector, emitter; scalar current reports collector current.
MOSFET channels support N/P polarity, custom threshold and beta, reverse operation,
cutoff leakage, linear and saturation regions, and analog/digital symbols. Their
terminal order is gate, source, drain, followed by the optional body terminal.
Scalar current reports channel drain current; terminal currents also include body
diodes. XML `default`, `default-body`, `default-nodiode` and `default-digital`
models are supported. Older XML MOSFETs retain numeric `vt` and `be`; an explicit
named model takes precedence over those values and legacy model flags. XML `<mm>`
declarations support custom threshold/beta, bulk and body-diode settings, and
analog/digital symbols. Diode-free MOSFETs restore saved gate/source/drain bias
and preserve mixed analog/digital startup timing. IGBTs expose gate, collector and
emitter terminals, restore saved internal biases, and support configurable MOS/PNP
gain, tail time and gate capacitances. Their scalar current reports collector
current; Reset clears internal bias and stored charge. Logic gates
and ICs use behavioral models; inverters honor the saved slew rate in V/ns and
propagate one stage per timestep in linear circuits. They participate in analog
iterations when nonlinear devices are present. This is not a transistor-level timing or thermal
model. Other custom diode models and unsupported component types are not
silently approximated. A 555 uses its control-voltage divider, supply-relative comparators, reset
and discharge leakage. A VCO uses its external timing capacitor and resistor currents, with 0.5/4.5 V switching thresholds, a 5 V output and independent capacitor common-mode voltage. Its control input supplies the R1 timing-resistor current. Phase comparators latch rising input edges and disconnect their output when both edges arrive; their high-impedance state needs an external electrical path. A ring counter advances on rising edges, preserves its
saved count on load, and has active-low reset and optional clock enable. Numeric displays support 1–32 independent inputs or an XML bus input (`bo="2"`), small/mirrored/rotated layouts, and a strict 2.5 V logic threshold. XML custom subcircuits preserve their named terminals, explicit internal nodes, nested models and saved component state. Their components participate in the parent circuit’s electrical solve, including external loading and shared ground. Scalar ports support small, mirrored and rotated layouts; custom bus ports and internal controlled expressions remain unsupported. Bus inputs retain signed integer values and drive their low bits; fractional imports truncate toward zero. Instruction displays decode 1–32 bus bits into the first matching range label, with bounded arithmetic substitutions and escaped SVG text. They read the current solved voltages and preserve signed 32-bit values. Numeric displays’ `displayValue` samples inputs before each solve, preserving the one-step display delay in linear circuits. Logic-output flag `4` retains its 1 MΩ pull-down load, including wire current accounting. Ideal wire-loop circulating current is indeterminate; the reported currents
satisfy KCL using a spanning tree.

XML routed wires (`<rw>`) retain their bends, voltage/current labels and current animation. Bus wires show signed decimal and hexadecimal values when requested by the source. Only their two endpoints connect electrically; intermediate bends and crossings do not create junctions.

Coincident terminals and exactly matching labeled nodes connect. Crossing wires without a shared terminal do
not connect. Each independent circuit island without a ground or ground-referenced source
uses one terminal as its voltage reference. Conflicting ideal sources, unresolved floating nodes,
overflow, convergence failure and exceeded resource limits produce errors.

Default bounds are 1 MiB input, 1,024 elements, 256 nodes, a 384-row matrix,
200,000 steps, 1,000 nonlinear iterations per attempt, 500 million estimated work
units, and 16 MiB SVG output. Step/work budgets apply to a simulation lifetime;
`reset()` restores them. Rendering and solving do not mutate the source circuit.
This private workspace is also available through the Falstad command's SDK.
