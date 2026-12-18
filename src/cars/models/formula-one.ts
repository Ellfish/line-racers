import type { CarModel } from '../model'

/**
 * Formula One — transcribed verbatim from ART.md §8.2 (121 bricks).
 * Papaya open-wheel racer: low flat front wing, raised narrow nose spine, full-width
 * floor plank, sidepods, engine cover with roll hoop, yellow driver's helmet, double rear wing.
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
    // y=0 — tyres, floor plank, low flat front wing (P at x13 spans the full width)
    [
      '................',
      '................',
      '...KKK....KKK.P.',
      '....PPPPPPPPPP..',
      '....PPPPPPPPPP..',
      '....PPPPPPPPPP..',
      '...KKK....KKK.P.',
      '................',
    ],
    // y=1 — tyre hubs, body + nose spine
    [
      '................',
      '................',
      '...KCK....KCK...',
      '....PPPPPPP.....',
      '....PPPPPPPPPP..',
      '....PPPPPPP.....',
      '...KCK....KCK...',
      '................',
    ],
    // y=2 — engine cover, open cockpit between the x7–8 walls, sidepods, high nose
    [
      '................',
      '................',
      '................',
      '....PPPPPPP.....',
      '....PPP..PPPP...',
      '....PPPPPPP.....',
      '................',
      '................',
    ],
    // y=3 — double rear wing (lower element, x2–3), engine top, driver helmet (Y)
    [
      '................',
      '................',
      '..pp............',
      '..pp............',
      '..ppPPPY........',
      '..pp............',
      '..pp............',
      '................',
    ],
    // y=4 — rear wing upper element (x2), roll hoop (C)
    [
      '................',
      '................',
      '..p.............',
      '..p.............',
      '..p...C.........',
      '..p.............',
      '..p.............',
      '................',
    ],
  ],
}
