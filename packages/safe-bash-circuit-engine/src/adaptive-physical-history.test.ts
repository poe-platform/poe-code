import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

const forcing = '<R x="240 240 160 240" wf="2" fr="100000" maxv=".5" bias=".5"/><r x="240 240 320 240" r="490000"/><VCCS x="320 240 416 240" ic="1" ex="0"/><w x="416 240 320 240"/><g x="416 272 480 272"/>';

for (const minimum of [2e-6, 1e-7]) for (const kind of ["capacitor", "inductor"])
  for (const backwardEuler of [false, true]) for (const series of kind === "capacitor" ? [0, 1] : [0]) {
    const header = `<cir f="65" ts="5e-6" mts="${minimum}">`;
    const passive = `<R x="800 100 760 100" maxv="5"/><r x="800 100 800 140" r="${kind === "capacitor" ? 100000 : 1000}"/>`
      + (kind === "capacitor"
        ? `<c x="800 140 800 180" f="${backwardEuler ? 2 : 0}" c="1e-8" vd="1" sr="${series}"/>`
        : `<l x="800 140 800 180" f="${backwardEuler ? 2 : 0}" l=".01" i=".001"/>`)
      + '<g x="800 180 800 220"/>';

    test(`${kind}, BE=${backwardEuler}, ESR=${series}, minimum=${minimum}: retries preserve an independent island`, () => {
      const combined = new CircuitSimulation(parseCircuit(header + forcing + passive + "</cir>"));
      const isolated = new CircuitSimulation(parseCircuit(header + passive + "</cir>"));
      let previous = combined.snapshot();
      for (let step = 0; step < 128; step++) {
        const state = combined.step(), dt = state.time - previous.time;
        const alone = isolated.step(dt), now = state.elements[7]!, old = previous.elements[7]!;
        expect(Math.abs(now.voltage - alone.elements[2]!.voltage)).toBeLessThan(1e-11);
        expect(Math.abs(now.current - alone.elements[2]!.current)).toBeLessThan(1e-12);
        if (kind === "capacitor") {
          const change = now.voltage - series * now.current - (old.voltage - series * old.current);
          const integrated = dt * (backwardEuler ? now.current : (now.current + old.current) / 2) / 1e-8;
          expect(Math.abs(change - integrated)).toBeLessThan(1e-11);
        } else {
          const integrated = dt * (backwardEuler ? now.voltage : (now.voltage + old.voltage) / 2) / .01;
          expect(Math.abs(now.current - old.current - integrated)).toBeLessThan(1e-12);
        }
        previous = state;
      }
    });
  }
