/**
 * Brownie sitting, side view facing right, in a 200×240 box. The home
 * screen fills this shape with today's drinks.
 */
export const SILHOUETTE_W = 200;
export const SILHOUETTE_H = 240;

export const SILHOUETTE_PATH = [
  'M40 236',
  // rump
  'C12 236 2 210 6 182',
  // back rising to the shoulders
  'C10 148 26 120 54 106',
  // dip at the back of the neck
  'C62 102 66 96 64 88',
  // back of the head
  'C62 64 78 46 100 42',
  // ear
  'C101 30 110 23 118 27',
  'C124 30 126 37 123 43',
  // forehead to a long, blunt snout
  'C148 43 170 52 184 70',
  'C196 86 196 106 186 114',
  // chin
  'C178 121 164 122 152 120',
  // chest down to the front paw
  'C149 146 153 176 159 200',
  'C165 215 180 222 178 232',
  'C177 236 172 236 166 236',
  'Z',
].join(' ');
