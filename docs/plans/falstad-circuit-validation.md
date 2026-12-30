# Circuit simulator and preview acceptance

## Package boundary

`safe-bash-circuit-engine` owns the plain-text parser, circuit topology, electrical
solver, deterministic simulation state, and SVG renderer. Implement independently
from equations, component datasheets, and public circuit-format examples. Do not
copy or translate CircuitJS implementation code.

`safe-bash-command-falstad` owns the bounded virtual command and an offline browser
ESM preview. The browser entry exports `mountCircuit(container, source, options)`
with `play`, `pause`, and `dispose`. Both consumers use the same engine. Neither
runtime accesses host processes or downloads assets.

## Execution plan

1. Test parser diagnostics, coordinate connections, DC electrical laws, transient
   RC/RL/RLC behavior, nonlinear diodes/LEDs, amplifier feedback, gate
   truth tables, and 555/4017 state transitions before implementing each feature.
2. Test virtual input/output, byte/work/memory limits, cancellation, source errors,
   public exports, browser lifecycle, and offline artifact loading.
3. Build a deterministic corpus of 1,000 distinct circuits. Record topology,
   component values, initial conditions, expected measurements and tolerances for
   each. Include different topology families, supply and timing ranges, component
   orientations, light/dark rendering, discrete and IC circuits. Parameter variants
   must be identified as variants, not claimed as unique topology families.
4. Execute this plan using ad-hoc tools under `out/falstad-validation`. Generate a
   static screenshot and an actual encoded 3 FPS video for every circuit. Use at
   least nine frames per video; advance simulated time between frames. Check frame
   count/rate using ffprobe and decode every video. Check expected numerical
   states, transitions, finite geometry, SVG validity, frame dimensions, component
   visibility, labels, and temporal behavior. A successful render alone is not a
   correctness pass. Static DC cases should remain static.
5. Inspect screenshots and video frame contact sheets visually, tracking every
   circuit ID. Investigate and fix every failure, retain original failure counts
   during the run, and repeat affected cases. No unsupported case counts as passed.
6. Have a separate agent stress the implementation, as required by safe-bash's
   instructions. Run maintained package checks and repository integration checks;
   commit the atomic result and verify remote-main delivery and CI.

## Evidence

Keep transient captures and logs in `out/falstad-validation`, never `/tmp`. Report
actual totals separately for simulation, screenshots, video encoding/decoding,
and visual review. Purge intermediate files after review. Completion requires
1,000/1,000 in every category, with no unresolved correctness failures. Do not
claim complete Falstad component coverage beyond the tested supported format.

## Completed visual and electrical run — December 29, 2026

The executed corpus contains 1,000 distinct source circuits: 25 topology families
with 40 parameter, orientation, and theme variants per family. It covers divider,
series/parallel and bridge networks, current sources, RC charge/discharge, RL
step/decay, LC/RLC transients, RC/RL filters, diodes, diode OR, LEDs, op-amp
feedback, gates, 555 astables, decade counters, and combined timer/counter/LEDs.
It does not represent 1,000 unique topologies or all Falstad component types.

All 1,000 pass independent electrical oracles and visual inspection of static
captures plus all nine decoded frames in each three-second, 3 FPS H.264 video.
The first electrical round passed 986 cases; 14 RL filter cases exposed coarse
sampling. Refining the timestep below L/R/40, without changing component values
or tolerances, made all 1,000 pass. Layout rerouting was rechecked against the
same electrical expectations, and every combined counter/LED case now includes
both illuminated and unilluminated samples.

Visual review found and resolved rotated glyphs, gate terminal coloring, LED
label clearance, clipped labels, overlapping fixture wiring, and a hidden source
branch. Every affected case was rendered, encoded, decoded, and reviewed again.
Final capture flattening removed black transparent corners in video; every
previously opaque pixel was verified unchanged. All 1,000 final videos have nine
640×480 decoded frames at 3 FPS, and decoded/source RGB error below 12 RMSE.

Transient corpus, measurements, captures, videos, contact sheets, and exact
review coverage are under `out/falstad-validation`; `acceptance.json` records the
final totals. This evidence is separate from maintained unit/integration checks.
