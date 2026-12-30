import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Live imports: explicit reference, first voltage-source fallback, then node order.
test.each([
  {
    "name": "none-false",
    "source": "v 0 0 0 80 0 0 40 5\nr 0 80 80 80 0 1000\nr 80 80 0 0 0 1000\nr 200 80 280 80 0 1000\nr 280 80 200 0 0 1000\nv 200 0 200 80 0 0 40 3",
    "voltages": [
      [
        0,
        5
      ],
      [
        5,
        2.5
      ],
      [
        2.5,
        0
      ],
      [
        0,
        -1.5
      ],
      [
        -1.5,
        -3
      ],
      [
        -3,
        0
      ]
    ]
  },
  {
    "name": "none-true",
    "source": "r 200 80 280 80 0 1000\nr 280 80 200 0 0 1000\nv 200 0 200 80 0 0 40 3\nv 0 0 0 80 0 0 40 5\nr 0 80 80 80 0 1000\nr 80 80 0 0 0 1000\n",
    "voltages": [
      [
        3,
        1.5
      ],
      [
        1.5,
        0
      ],
      [
        0,
        3
      ],
      [
        -9.757794572351486e-11,
        4.999999999902422
      ],
      [
        4.999999999902422,
        2.4999999999024216
      ],
      [
        2.4999999999024216,
        -9.757794572351486e-11
      ]
    ]
  },
  {
    "name": "ground-false",
    "source": "g 0 0 0 32 0\nv 0 0 0 80 0 0 40 5\nr 0 80 80 80 0 1000\nr 80 80 0 0 0 1000\nr 200 80 280 80 0 1000\nr 280 80 200 0 0 1000\nv 200 0 200 80 0 0 40 3",
    "voltages": [
      [
        0
      ],
      [
        0,
        5
      ],
      [
        5,
        2.5
      ],
      [
        2.5,
        0
      ],
      [
        0,
        -1.5
      ],
      [
        -1.5,
        -3
      ],
      [
        -3,
        0
      ]
    ]
  },
  {
    "name": "ground-true",
    "source": "g 0 0 0 32 0\nr 200 80 280 80 0 1000\nr 280 80 200 0 0 1000\nv 200 0 200 80 0 0 40 3\nv 0 0 0 80 0 0 40 5\nr 0 80 80 80 0 1000\nr 80 80 0 0 0 1000\n",
    "voltages": [
      [
        0
      ],
      [
        0,
        -1.5
      ],
      [
        -1.5,
        -3
      ],
      [
        -3,
        0
      ],
      [
        0,
        5
      ],
      [
        5,
        2.5
      ],
      [
        2.5,
        0
      ]
    ]
  },
  {
    "name": "rail-false",
    "source": "R 0 0 0 32 0 0 40 2\nv 0 0 0 80 0 0 40 5\nr 0 80 80 80 0 1000\nr 80 80 0 0 0 1000\nr 200 80 280 80 0 1000\nr 280 80 200 0 0 1000\nv 200 0 200 80 0 0 40 3",
    "voltages": [
      [
        2
      ],
      [
        2,
        7
      ],
      [
        7,
        4.5
      ],
      [
        4.5,
        2
      ],
      [
        0,
        -1.5
      ],
      [
        -1.5,
        -3
      ],
      [
        -3,
        0
      ]
    ]
  },
  {
    "name": "rail-true",
    "source": "R 0 0 0 32 0 0 40 2\nr 200 80 280 80 0 1000\nr 280 80 200 0 0 1000\nv 200 0 200 80 0 0 40 3\nv 0 0 0 80 0 0 40 5\nr 0 80 80 80 0 1000\nr 80 80 0 0 0 1000\n",
    "voltages": [
      [
        2
      ],
      [
        0,
        -1.5
      ],
      [
        -1.5,
        -3
      ],
      [
        -3,
        0
      ],
      [
        2,
        7
      ],
      [
        7,
        4.5
      ],
      [
        4.5,
        2
      ]
    ]
  }
])("floating islands retain the live reference in $name order", ({ source, voltages }) => {
  const state = new CircuitSimulation(parseCircuit(source)).step();
  voltages.forEach((pins, i) => pins.forEach((v, p) => expect(state.elements[i]!.voltages[p]).toBeCloseTo(v, 8)));
});

test("unchanged Lissajous example uses the first wire as the last two islands' reference", () => {
  const circuit = parseCircuit("$ 1 5.0E-6 52.86996988945491 50 5.0 50\n118 160 208 160 80 0 1 100.0 5.0 0.0 0.0 0.5\n118 160 400 160 256 0 1 104.0 5.0 0.0 0.0 0.5\nw 160 80 208 80 0\nw 160 208 208 208 0\nw 160 256 208 256 0\nw 160 400 208 400 0\np 208 80 208 208 0\np 208 256 208 400 0\n118 288 208 288 80 0 1 40.0 5.0 0.0 0.0 0.5\n118 288 400 288 256 0 1 101.0 5.0 0.0 0.0 0.5\nw 288 80 336 80 0\nw 288 208 336 208 0\nw 288 256 336 256 0\nw 288 400 336 400 0\nw 416 256 464 256 0\nw 416 80 464 80 0\nw 416 208 464 208 0\nw 416 400 464 400 0\n118 416 208 416 80 0 1 91.0 5.0 0.0 0.0 0.5\n118 416 400 416 256 0 1 30.0 5.0 0.0 0.0 0.5\np 336 80 336 208 0\np 336 256 336 400 0\np 464 80 464 208 0\np 464 256 464 400 0\no 6 64 0 226 5.0 6.4 0 7\no 20 64 0 226 5.0 6.4 1 21\no 22 64 0 226 5.0 6.4 2 23\n");
  const state = new CircuitSimulation(circuit).advance(.00002);
  for (const i of [14, 15]) expect(state.elements[i]!.voltages[0]).toBeCloseTo(0, 12);
  for (const i of [18, 19]) {
    expect(state.elements[i]!.voltages[0]).toBeLessThan(0);
    expect(state.elements[i]!.voltages[1]).toBeCloseTo(0, 12);
  }
  expect(state.elements[0]!.voltages[0]).toBeCloseTo(0, 12);
  expect(state.elements[0]!.voltages[1]).toBeGreaterThan(0);
});
