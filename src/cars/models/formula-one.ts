import type { CarModel } from '../model'

/**
 * Formula One — transcribed verbatim from ART.md §8.2 (110 bricks).
 * Papaya open-wheel racer: flush flat front edge (nothing protrudes past the wheels — §12.22),
 * narrow spine ending at the front axle, full-width floor plank, sidepods, engine cover with
 * roll hoop, yellow driver's helmet, double rear wing.
 * Span x3–12: the same 10-unit length as the rest of the roster (§12.20).
 * No face.
 * Legend: P papaya · p papayaDark · K black · C chrome · Y yellow · '.' empty
 * Rows are z 0→7 (top→bottom); each row is x 0→15 (left→right = REAR→FRONT; forward = +x).
 */
export const FORMULA_ONE: CarModel = {
  id: 'formula-one',
  name: 'Formula One',
  legend: {
    P: 'papaya',
    p: 'papayaDark',
    K: 'black',
    C: 'chrome',
    Y: 'yellow',
  },
  layers: [
    // y=0 — tyres, floor plank, flush flat front edge (floor ends at x12, no protruding wing)
    [
      '................',
      '................',
      '...KKK...KKK....',
      '....PPPPPPPPP...',
      '....PPPPPPPPP...',
      '....PPPPPPPPP...',
      '...KKK...KKK....',
      '................',
    ],
    // y=1 — tyre hubs, body + spine ending at the front axle (x10)
    [
      '................',
      '................',
      '...KCK...KCK....',
      '....PPPPPPP.....',
      '....PPPPPPP.....',
      '....PPPPPPP.....',
      '...KCK...KCK....',
      '................',
    ],
    // y=2 — engine cover, open cockpit between the x7–8 walls, sidepods
    [
      '................',
      '................',
      '................',
      '....PPPPPPP.....',
      '....PPP..PP.....',
      '....PPPPPPP.....',
      '................',
      '................',
    ],
    // y=3 — double rear wing (lower element, x3–4), engine top, driver helmet (Y)
    [
      '................',
      '................',
      '...pp...........',
      '...pp...........',
      '...ppPPY........',
      '...pp...........',
      '...pp...........',
      '................',
    ],
    // y=4 — rear wing upper element (x3), roll hoop (C)
    [
      '................',
      '................',
      '...p............',
      '...p............',
      '...p..C.........',
      '...p............',
      '...p............',
      '................',
    ],
  ],
}
