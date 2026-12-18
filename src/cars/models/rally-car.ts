import type { CarModel } from '../model'

/**
 * Rally car — transcribed verbatim from ART.md §8.3 (126 bricks).
 * Boxy leaf-green rally hatch: rear mudflap + front skid plate, dark skirts, W-Y-W door panels,
 * three yellow nose light lamps, tall glass cabin, white roof with dark scoop and whip antenna.
 * No face.
 * Legend: L leafGreen · l rallyGreenDark · K black · C chrome · W white · G glass · Y yellow · '.' empty
 * Rows are z 0→7 (top→bottom); each row is x 0→15 (left→right = REAR→FRONT; forward = +x).
 */
export const RALLY_CAR: CarModel = {
  id: 'rally-car',
  name: 'Rally Car',
  legend: {
    L: 'leafGreen',
    l: 'rallyGreenDark',
    K: 'black',
    C: 'chrome',
    W: 'white',
    G: 'glass',
    Y: 'yellow',
  },
  layers: [
    // y=0 — tyres, rear mudflap (l at x3), front skid (l at x12)
    [
      '................',
      '................',
      '....KKK...KKK...',
      '...l........l...',
      '...l........l...',
      '...l........l...',
      '....KKK...KKK...',
      '................',
    ],
    // y=1 — tyre hubs, dark skirts, light centre band
    [
      '................',
      '................',
      '....KCK...KCK...',
      '...llllllllll...',
      '...LLLLLLLLLL...',
      '...llllllllll...',
      '....KCK...KCK...',
      '................',
    ],
    // y=2 — door panels W-Y-W both flanks, three nose light lamps (Y at x12)
    [
      '................',
      '................',
      '................',
      '...LLLLWYWLLY...',
      '...LLLLLLLLLY...',
      '...LLLLWYWLLY...',
      '................',
      '................',
    ],
    // y=3 — cabin glass with pillar frames (hollow centre, roof covers it)
    [
      '................',
      '................',
      '................',
      '....LGGGGGL.....',
      '................',
      '....LGGGGGL.....',
      '................',
      '................',
    ],
    // y=4 — white roof with dark scoop (l at x9)
    [
      '................',
      '................',
      '................',
      '....WWWWWWW.....',
      '....WWWWWlW.....',
      '....WWWWWWW.....',
      '................',
      '................',
    ],
    // y=5 — whip antenna (K at x4)
    [
      '................',
      '................',
      '................',
      '....K...........',
      '................',
      '................',
      '................',
      '................',
    ],
  ],
}
