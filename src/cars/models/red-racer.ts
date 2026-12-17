import type { CarModel } from '../model'

/**
 * v1 hero car — transposed verbatim from ART.md §8 (128 bricks).
 * Legend: R racerRed · r racerRedDark · K black · W white · G glass · C chrome · Y yellow · '.' empty
 * Rows are z 0→7 (top→bottom); each row is x 0→15 (left→right = forward).
 */
export const RED_RACER: CarModel = {
  id: 'red-racer',
  name: 'Red Racer',
  legend: {
    R: 'racerRed',
    r: 'racerRedDark',
    K: 'black',
    W: 'white',
    G: 'glass',
    C: 'chrome',
    Y: 'yellow',
  },
  layers: [
    // y=0 — tyre bottoms
    [
      '................',
      '................',
      '....KK....KK....',
      '................',
      '................',
      '................',
      '....KK....KK....',
      '................',
    ],
    // y=1 — chrome bumpers, body base, hub glints
    [
      '................',
      '................',
      '....KC....KC....',
      '...CRRRRRRRRC...',
      '...CRRRRRRRRC...',
      '...CRRRRRRRRC...',
      '....KC....KC....',
      '................',
    ],
    // y=2 — mouth, side badges, exhaust
    [
      '................',
      '................',
      '................',
      '...KRRWYWRRRR...',
      '...WRRRRRRRRC...',
      '...KRRWYWRRRR...',
      '................',
      '................',
    ],
    // y=3 — hood, eye bottoms, windshield, cab, engine hump
    [
      '................',
      '................',
      '......W.........',
      '...RRRWGGRRr....',
      '...RRRRGGRRr....',
      '...RRRWGGRRr....',
      '......W.........',
      '................',
    ],
    // y=4 — eye tops + pupils, roof + roundel, wing
    [
      '................',
      '................',
      '......W.........',
      '......KRRRRCC...',
      '......RRWYRCC...',
      '......KRRRRCC...',
      '......W.........',
      '................',
    ],
  ],
}
