import type { CarModel } from '../model'

/**
 * v1 stock car — transcribed verbatim from ART.md §8.1 (146 bricks).
 * Toy-like NASCAR-style stock car: racing-blue body, dark-blue rocker skirts, splitter, spoiler,
 * white door number panels, full-width glass band, roof number patch. No face.
 * Legend: R racingBlue · r racingBlueDark · K black · W white · G glass · C chrome · '.' empty
 * Rows are z 0→7 (top→bottom); each row is x 0→15 (left→right = REAR→FRONT; forward = +x).
 */
export const STOCK_CAR: CarModel = {
  id: 'stock-car',
  name: 'Stock Car',
  legend: {
    R: 'racingBlue',
    r: 'racingBlueDark',
    K: 'black',
    W: 'white',
    G: 'glass',
    C: 'chrome',
  },
  layers: [
    // y=0 — tyre bottoms + splitter lip
    [
      '................',
      '................',
      '....KKK..KKK....',
      '............r...',
      '............r...',
      '............r...',
      '....KKK..KKK....',
      '................',
    ],
    // y=1 — lower body: rockers + valances, chrome exhaust, hub glints
    [
      '................',
      '................',
      '....KKC..KKC....',
      '...rrrrrrrrrr...',
      '...CRRRRRRRRr...',
      '...rrrrrrrrrr...',
      '....KKC..KKC....',
      '................',
    ],
    // y=2 — beltline: door number panels, grille accent
    [
      '................',
      '................',
      '................',
      '...RRWrWRRRRR...',
      '...RRRRRRRRRr...',
      '...RRWrWRRRRR...',
      '................',
      '................',
    ],
    // y=3 — shoulder: rear deck, full-width glass band, long hood
    [
      '................',
      '................',
      '................',
      '...RGGGGRRRRR...',
      '...RGGGGRRRRR...',
      '...RGGGGRRRRR...',
      '................',
      '................',
    ],
    // y=4 — glass band top, spoiler blade, wing mirrors
    [
      '................',
      '................',
      '.......R........',
      '...rGGGG........',
      '...rGGGG........',
      '...rGGGG........',
      '.......R........',
      '................',
    ],
    // y=5 — roof + roof number patch
    [
      '................',
      '................',
      '................',
      '....RRRR........',
      '....RWWR........',
      '....RRRR........',
      '................',
      '................',
    ],
  ],
}
