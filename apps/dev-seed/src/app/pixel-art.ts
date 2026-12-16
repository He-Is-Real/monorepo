/**
 * The pixel art of the dataset's written story `seed_w12`: our own drawing of a lighthouse at
 * night, one character a pixel, with what scaling goes wrong on first: single-pixel stars, a
 * chequered light beam and a dithered sky. `src/media/generate.ts` turns it into a WebP.
 */
export const LIGHTHOUSE = [
  '........................................',
  '.................w....................w.',
  '.........w...................kw.........',
  '..w..........y.y.............rr.........',
  '..............y.y.y.y..w....rrrr........',
  '..........yy.y.y.y.y.y.y.y..kyyk........',
  '.........yy..wy.y.y.y.y.y.y.kyyk........',
  '........yyy..y.y.y.y.y....k.kyyk.k..w...',
  '......w.yyy...y.y.........kkkkkkkk......',
  '.........yy.........w......rrrrrk.......',
  '..........yy...............rrrrrk.......',
  '...........................rrrrrkw......',
  '....w......................wwwwwk.......',
  'd...d...d...d...d...d...d..wwkwwk...d...',
  '..........................wwwwwwwk......',
  'dd.ddd.ddd.ddd.ddd.ddd.dddrrrrrrrk.ddd.d',
  'd.d.d.d.d.d.d.d.d.d.d.d.d.rrrrrrrkd.d.d.',
  'ddddddddddddddddddddddddddrrrrrrrkdddddd',
  'ddddddddddddddddddddddddddwwwwwwwkdddddd',
  'ddddddddddddddddddddddddddwwwkkwwkdddddd',
  'sssssssssssssssssssssssssswwwkkwwkssssss',
  'sssssssssfssssssssssfsssGgrrrkkrrkggssss',
  'ffsssssssssffsssssssssgGggGggGggGggGggss',
  'ssfssssssssssfsssssssgGggGggGggGggGggGgs',
  'ssssffsssssssssffsssgGggGggGggGggGggGggs',
  'ssssssfssssssssssfssssgGggGggGggGggGgssf',
  'ssssssssffsssssssssffsssssssssffssssssss',
  'ssssssssssfssssssssssfssssssssssfsssssss',
  'sffsssssssssffsssssssssffsssssssssffssss',
  'sssfssssssssssfssssssssssfssssssssssfsss',
] as const;

/** The colour of each character, as red, green and blue. */
export const PALETTE: Record<string, readonly [number, number, number]> = {
  '.': [24, 20, 56], // night sky
  d: [58, 44, 96], // sky near the sea
  w: [250, 246, 232], // stars and the white bands
  y: [255, 212, 92], // moon, lamp and beam
  r: [206, 58, 62], // red bands and roof
  k: [16, 14, 28], // outlines
  s: [22, 74, 112], // sea
  f: [96, 178, 198], // foam
  g: [60, 122, 72], // grass
  G: [36, 84, 56], // grass in shade
};
