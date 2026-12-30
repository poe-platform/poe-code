import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Controlled loaded terminal measurements from live CircuitJS1.
test.each([
  {
    "gain": -1,
    "flags": 0,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 0 -1\nr 272 224 192 224 0 1000\ng 192 224 192 256 0\nR 272 288 240 288 0 0 40 4\nr 368 256 448 256 0 100\ng 448 256 448 288 0\n"
  },
  {
    "gain": -1,
    "flags": 1,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 1 -1\nr 272 224 192 224 0 1000\ng 192 224 192 256 0\nR 272 256 240 256 0 0 40 4\nr 320 240 400 240 0 100\ng 400 240 400 272 0\n"
  },
  {
    "gain": -1,
    "flags": 1024,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 1024 -1\nr 368 224 448 224 0 1000\ng 448 224 448 256 0\nR 368 288 400 288 0 0 40 4\nr 272 256 192 256 0 100\ng 192 256 192 288 0\n"
  },
  {
    "gain": -1,
    "flags": 2048,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 2048 -1\nr 272 288 192 288 0 1000\ng 192 288 192 320 0\nR 272 224 240 224 0 0 40 4\nr 368 256 448 256 0 100\ng 448 256 448 288 0\n"
  },
  {
    "gain": 1,
    "flags": 0,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 0 1\nr 272 224 192 224 0 1000\ng 192 224 192 256 0\nR 272 288 240 288 0 0 40 4\nr 368 256 448 256 0 100\ng 448 256 448 288 0\n"
  },
  {
    "gain": 1,
    "flags": 1,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 1 1\nr 272 224 192 224 0 1000\ng 192 224 192 256 0\nR 272 256 240 256 0 0 40 4\nr 320 240 400 240 0 100\ng 400 240 400 272 0\n"
  },
  {
    "gain": 1,
    "flags": 1024,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 1024 1\nr 368 224 448 224 0 1000\ng 448 224 448 256 0\nR 368 288 400 288 0 0 40 4\nr 272 256 192 256 0 100\ng 192 256 192 288 0\n"
  },
  {
    "gain": 1,
    "flags": 2048,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 2048 1\nr 272 288 192 288 0 1000\ng 192 288 192 320 0\nR 272 224 240 224 0 0 40 4\nr 368 256 448 256 0 100\ng 448 256 448 288 0\n"
  },
  {
    "gain": 2,
    "flags": 0,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 0 2\nr 272 224 192 224 0 1000\ng 192 224 192 256 0\nR 272 288 240 288 0 0 40 4\nr 368 256 448 256 0 100\ng 448 256 448 288 0\n"
  },
  {
    "gain": 2,
    "flags": 1,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 1 2\nr 272 224 192 224 0 1000\ng 192 224 192 256 0\nR 272 256 240 256 0 0 40 4\nr 320 240 400 240 0 100\ng 400 240 400 272 0\n"
  },
  {
    "gain": 2,
    "flags": 1024,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 1024 2\nr 368 224 448 224 0 1000\ng 448 224 448 256 0\nR 368 288 400 288 0 0 40 4\nr 272 256 192 256 0 100\ng 192 256 192 288 0\n"
  },
  {
    "gain": 2,
    "flags": 2048,
    "source": "$ 1 5e-6 10 50 5 50\n179 272 224 304 224 2048 2\nr 272 288 192 288 0 1000\ng 192 288 192 320 0\nR 272 224 240 224 0 0 40 4\nr 368 256 448 256 0 100\ng 448 256 448 288 0\n"
  }
])
("current conveyor gain $gain flags $flags preserves terminal loading", ({ gain, flags, source }) => {
  const circuit = parseCircuit(source);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltages).toEqual([4, 4, gain * .4]);
  expect(state.elements[0]!.current).toBe(0);
  expect(state.elements[0]!.currents).toEqual([-.004, 0, -.004 * gain]);
  expect(state.elements[3]!.current).toBe(0);
  const spacing = flags & 1 ? 16 : 32;
  expect(elementPins(circuit.elements[0]!)).toEqual([[flags & 1024 ? 272 + 3 * spacing : 272, flags & 2048 ? 224 + 2 * spacing : 224], [flags & 1024 ? 272 + 3 * spacing : 272, flags & 2048 ? 224 : 224 + 2 * spacing], [flags & 1024 ? 272 : 272 + 3 * spacing, 224 + spacing]]);
  expect(renderCircuit(circuit, state)).toContain("current-conveyor");
});

test("XML current conveyor preserves gain and geometry", () => {
  const xml = parseCircuit('<cir><CC2 x="272 224 304 224" f="1024" ga="-1"/></cir>');
  expect(xml.elements[0]).toEqual({ ...parseCircuit("179 272 224 304 224 1024 -1").elements[0], line: 2 });
});
