// The twelve themes that come with InSys Slides, and how a theme becomes a master with its
// eleven layouts for a slide of any size. The themes are InSys's own: their colours, font
// pairings and decoration are made here, from the fonts that ship with the app.
import { emptyDeck, newId, para, textBody } from './model.js';
import { scheme, rgb } from './units.js';

/** Heading and body fonts that go together. Any pair can be put on any theme. */
export const FONT_PAIRS = [
  { id: 'inter', name: 'Inter', major: 'Inter', minor: 'Inter' },
  { id: 'montserrat-open', name: 'Montserrat and Open Sans', major: 'Montserrat', minor: 'Open Sans' },
  { id: 'playfair-lato', name: 'Playfair Display and Lato', major: 'Playfair Display', minor: 'Lato' },
  { id: 'oswald-roboto', name: 'Oswald and Roboto', major: 'Oswald', minor: 'Roboto' },
  { id: 'merriweather-open', name: 'Merriweather and Open Sans', major: 'Merriweather', minor: 'Open Sans' },
  { id: 'garamond-lato', name: 'EB Garamond and Lato', major: 'EB Garamond', minor: 'Lato' },
  { id: 'lora-inter', name: 'Lora and Inter', major: 'Lora', minor: 'Inter' },
  { id: 'roboto', name: 'Roboto', major: 'Roboto', minor: 'Roboto' },
  { id: 'carlito', name: 'Carlito (like Calibri)', major: 'Carlito', minor: 'Carlito' },
  { id: 'arimo', name: 'Arimo (like Arial)', major: 'Arimo', minor: 'Arimo' },
];

// A variant is the theme in other colours: [name, dark?, dk1, lt1, dk2, lt2, six accents, link, visited link]
const v = (name, dark, dk1, lt1, dk2, lt2, accents, hlink = '2563EB', fol = '7C3AED') => ({ name, dark, colors: { dk1, lt1, dk2, lt2, accent1: accents[0], accent2: accents[1], accent3: accents[2], accent4: accents[3], accent5: accents[4], accent6: accents[5], hlink, folHlink: fol } });

/**
 * deco: what the master draws behind every slide. titleSlide: how the first layout is set out.
 * title: [size pt, bold, align, colour]. bullet: the marker of the first level.
 */
export const THEMES = [
  {
    id: 'paper', name: 'Paper', fonts: 'inter', deco: 'none', titleSlide: 'center', title: [40, true, 'l', 'tx1'], bullet: '•',
    variants: [
      v('Ink', false, '111827', 'FFFFFF', '374151', 'F3F4F6', ['2563EB', 'F97316', '10B981', 'EAB308', '8B5CF6', 'EF4444']),
      v('Moss', false, '1F2A22', 'FFFFFF', '3F4D43', 'F1F5F0', ['3F7D58', 'D9822B', '2F6F8F', 'C2A83E', '8A5A9B', 'C4553E']),
      v('Plum', false, '241C2B', 'FFFFFF', '4A3D55', 'F6F2F8', ['7B3FA0', 'E0733A', '2E8C8C', 'D1A93A', '4B63C9', 'D0456A']),
      v('Night', true, '0F172A', 'F8FAFC', '1E293B', 'E2E8F0', ['60A5FA', 'FB923C', '34D399', 'FACC15', 'A78BFA', 'F87171'], '93C5FD', 'C4B5FD'),
    ],
  },
  {
    id: 'marigold', name: 'Marigold', fonts: 'playfair-lato', deco: 'band-left', titleSlide: 'left', title: [40, true, 'l', 'tx1'], bullet: '•',
    variants: [
      v('Marigold', false, '1D2A44', 'FFFFFF', '3B465C', 'FBF3DC', ['F2BD2C', '1D2A44', 'C9D2E3', 'D9822B', '5B8DB8', '8A92A3']),
      v('Coral', false, '2B2230', 'FFFFFF', '4E4455', 'FCEDE8', ['EE6C4D', '2B2230', 'E0D4E6', 'F2A541', '5C7AEA', '8E8496']),
      v('Sage', false, '1F2D2A', 'FFFFFF', '42524E', 'EAF2EC', ['7FB069', '1F2D2A', 'CFE0D3', 'E3B23C', '4F86A6', '8A9A95']),
      v('Dusk', true, '171C2B', 'FDF8EC', '2A3145', 'F2E6C4', ['F2BD2C', 'FDF8EC', '56617C', 'E58F3B', '7FB2DB', 'A3ABBD'], 'F6D169', 'D8C9F2'),
    ],
  },
  {
    id: 'harbour', name: 'Harbour', fonts: 'montserrat-open', deco: 'band-top', titleSlide: 'panel', title: [36, true, 'l', 'tx1'], bullet: '▪',
    variants: [
      v('Harbour', false, '13233B', 'FFFFFF', '1F5FB4', 'EEF4FB', ['1F5FB4', '2EA3A3', 'F2A93B', 'E0603F', '7A5CC7', '5B6B82']),
      v('Pine', false, '14261F', 'FFFFFF', '1F6B4E', 'EDF6F1', ['1F6B4E', '2A8FA8', 'E2A93A', 'D2603B', '6E62B8', '5E6F66']),
      v('Brick', false, '2B1A16', 'FFFFFF', '9C3B25', 'FBF0EC', ['9C3B25', '2C7A7B', 'E4A63A', '4F6FB5', '8A5AA0', '7A6660']),
      v('Deep', true, '0C1A2E', 'F5F9FF', '17355F', 'DCE9F8', ['5AA2F2', '4FD1C5', 'F6C453', 'F28B6B', 'B39DF2', '9AA9BF'], '8EC0F8', 'CDBDF7'),
    ],
  },
  {
    id: 'ledger', name: 'Ledger', fonts: 'garamond-lato', deco: 'underline', titleSlide: 'left', title: [42, false, 'l', 'tx1'], bullet: '–',
    variants: [
      v('Cream', false, '2A2622', 'FBF8F1', '5B544B', 'EFE8D8', ['8C4A2F', '2F5D62', 'B58B2A', '5B6C8F', '7A4F6D', '6B7F4E']),
      v('Slate', false, '1E2530', 'F7F8FA', '4A5568', 'E6E9EE', ['33507A', '8C4A2F', '3E7C6A', 'B58B2A', '6C4E8A', '7B8494']),
      v('Rose', false, '2E2124', 'FCF6F5', '5E4A4E', 'F2E3E1', ['A64B5A', '3F6C7A', 'B8893A', '6B5C9A', '4E7D5B', '8A7A7D']),
      v('Ink', true, '1B1A18', 'F4EFE4', '2E2B27', 'E4DAC4', ['D9A679', '86B8B0', 'E2C36B', '9BB0D6', 'C7A0BC', 'AEC08A'], 'E7C29F', 'D5BFE0'),
    ],
  },
  {
    id: 'studio', name: 'Studio', fonts: 'oswald-roboto', deco: 'corner', titleSlide: 'band-bottom', title: [44, false, 'l', 'tx1'], bullet: '■',
    variants: [
      v('Black', true, '111111', 'FFFFFF', '1F1F1F', 'EDEDED', ['FFD23F', 'EE4266', '3BCEAC', '540D6E', '0EAD69', '8D99AE'], 'FFE27A', 'F2A7BA'),
      v('White', false, '111111', 'FFFFFF', '2B2B2B', 'F2F2F2', ['EE4266', '111111', '3BCEAC', 'FFD23F', '540D6E', '8D99AE']),
      v('Cobalt', true, '0B1F4B', 'FFFFFF', '14306E', 'E3EAFB', ['FF7A59', '5ED3F3', 'FFD166', 'A0E8AF', 'D4A5FF', '9AA8C7'], '9FD8F5', 'E0C4FF'),
      v('Forest', true, '10231A', 'F6FFF9', '1A3A2B', 'DDF2E5', ['B8E986', 'FFB86B', '7FDBDA', 'FFE08A', 'E3A6D8', '9DB5A7'], 'CDF2A5', 'F0C7E8'),
    ],
  },
  {
    id: 'meadow', name: 'Meadow', fonts: 'lora-inter', deco: 'footer-bar', titleSlide: 'center', title: [38, true, 'l', 'tx2'], bullet: '•',
    variants: [
      v('Meadow', false, '22302A', 'FFFFFF', '2F6B4A', 'F0F6EE', ['4C9A6A', 'E9B44C', '3A7CA5', 'D96C4E', '8B6FB3', '7C8C82']),
      v('Shore', false, '1F2B33', 'FFFFFF', '2A6F8E', 'EDF5F8', ['3A8FB7', 'F2B950', '4CA38A', 'E0705A', '8A77C2', '7B8A93']),
      v('Clay', false, '33261F', 'FFFFFF', '9A5A3C', 'F8F1EA', ['B8683F', '4E8C7A', 'E0A93E', '5C7FB0', '9A6C9E', '8E7F76']),
      v('Fern', true, '14201A', 'F4FAF5', '1F3A2B', 'DCEBDF', ['7CCB98', 'F3CB73', '6FB4DA', 'EE9479', 'B8A2E0', 'A5B5AB'], 'A6DDBA', 'D2C4EE'),
    ],
  },
  {
    id: 'signal', name: 'Signal', fonts: 'montserrat-open', deco: 'panel-left', titleSlide: 'panel', title: [36, true, 'l', 'tx1'], bullet: '•',
    variants: [
      v('Red', false, '1A1A1A', 'FFFFFF', 'C2261F', 'F5F5F5', ['E03A2F', '1A1A1A', 'F5B82E', '2B7FD4', '2FA36B', '8A8A8A']),
      v('Blue', false, '14181F', 'FFFFFF', '1B55C0', 'F3F6FB', ['2468E5', '14181F', 'F5B82E', 'E0493E', '23A07A', '8690A0']),
      v('Green', false, '141C17', 'FFFFFF', '147A4A', 'F2F8F4', ['1C9A5E', '141C17', 'F2B632', 'E0553E', '2E7BD0', '85918A']),
      v('Violet', false, '1B1624', 'FFFFFF', '5B2DBD', 'F6F3FC', ['6D3BE0', '1B1624', 'F2B632', 'E04B6B', '1F9C9C', '8D8799']),
    ],
  },
  {
    id: 'atlas', name: 'Atlas', fonts: 'merriweather-open', deco: 'frame', titleSlide: 'center', title: [36, true, 'ctr', 'tx1'], bullet: '•',
    variants: [
      v('Navy', false, '1B2A41', 'FFFFFF', '324A5F', 'F1F4F7', ['1B4965', 'C8553D', '5FA8D3', 'E0A458', '6B8F71', '8D99AE']),
      v('Olive', false, '2A2D1F', 'FFFFFF', '4A5240', 'F4F5EE', ['5F6F3A', 'B5532F', '3F7C85', 'D9A441', '7B5E86', '8E927F']),
      v('Wine', false, '2D1B22', 'FFFFFF', '5A3644', 'F8F1F3', ['7D2E46', '2F6F7E', 'D3A04A', '4D6AA8', '5E8C61', '948087']),
      v('Chart', true, '14213D', 'FAF8F2', '22335B', 'E9E3D3', ['FCA311', '8ECAE6', 'E5E5E5', 'F28482', '84A59D', 'A5B0C7'], 'FDC25A', 'BFE3F2'),
    ],
  },
  {
    id: 'graphite', name: 'Graphite', fonts: 'roboto', deco: 'dots', titleSlide: 'left', title: [38, true, 'l', 'tx1'], bullet: '•',
    variants: [
      v('Graphite', false, '202124', 'FFFFFF', '5F6368', 'F1F3F4', ['3C4043', '1A73E8', 'E8710A', '188038', 'A142F4', 'D93025']),
      v('Steel', false, '1C232B', 'FFFFFF', '51606E', 'EEF2F5', ['3E5C76', 'E07A3F', '2A9D8F', 'E9C46A', '7D6BB5', 'D1495B']),
      v('Sand', false, '2B2823', 'FFFFFF', '6B645A', 'F5F2EC', ['7A6F5D', 'C4622D', '2F7F86', 'D4A72C', '6E5A99', 'B8434E']),
      v('Carbon', true, '18191B', 'F5F5F5', '2A2C30', 'E0E0E0', ['9AA0A6', '8AB4F8', 'FCAD70', '81C995', 'C58AF9', 'F28B82'], 'AECBFA', 'D7AEFB'),
    ],
  },
  {
    id: 'sorbet', name: 'Sorbet', fonts: 'montserrat-open', deco: 'gradient', titleSlide: 'center', title: [38, true, 'l', 'tx1'], bullet: '•',
    variants: [
      v('Peach', false, '3A2A35', 'FFFFFF', '6A4C5E', 'FFE8DC', ['F28C6B', 'B565A7', 'F2C14E', '5FB0B7', '7B8CDE', 'A08C98']),
      v('Mint', false, '213A36', 'FFFFFF', '3F6660', 'DDF5EC', ['3DB89B', '4F86C6', 'F2C14E', 'EE7B6B', '9A7FD1', '8AA39E']),
      v('Lilac', false, '2E2A45', 'FFFFFF', '554E7A', 'ECE6FB', ['8C6FE0', 'E0709F', 'F2C14E', '45B3B3', '5C8FE0', '9792AD']),
      v('Sky', false, '1F3147', 'FFFFFF', '3E5D80', 'DFEEFB', ['4A9BE8', '7C6FE0', 'F2C14E', 'EE7B6B', '3DB89B', '8C9BAD']),
    ],
  },
  {
    id: 'blueprint', name: 'Blueprint', fonts: 'roboto', deco: 'grid', titleSlide: 'left', title: [38, true, 'l', 'tx1'], bullet: '›',
    variants: [
      v('Blueprint', true, '0E2A47', 'F2F8FF', '14406B', 'D6E8FA', ['7FD1FF', 'FFD166', 'FF8A7A', '9BE7C4', 'D0B3FF', '9FB5CC'], 'A9E0FF', 'DCC9FF'),
      v('Draft', false, '14406B', 'FFFFFF', '2C5F92', 'EAF3FC', ['1F7AC2', 'E0892B', 'D9534F', '2E9E77', '7A5FC7', '6F87A0']),
      v('Chalk', true, '1F2A24', 'F4F8F3', '2E4035', 'DCE8DD', ['B7E4C7', 'FFE08A', 'FFAB91', '9AD4E6', 'D7B8F3', 'A9B8AE'], 'CDEFD8', 'E5D2F7'),
      v('Carbon', true, '1E1E1E', 'F5F5F5', '333333', 'DDDDDD', ['F5F5F5', 'FFC857', 'FF7F6B', '7FDBCA', 'C3A6FF', 'A8A8A8'], 'FFFFFF', 'DCCBFF'),
    ],
  },
  {
    id: 'nocturne', name: 'Nocturne', fonts: 'playfair-lato', deco: 'underline', titleSlide: 'center', title: [40, false, 'ctr', 'tx1'], bullet: '•',
    variants: [
      v('Gold', true, '15131C', 'F7F3EA', '26222F', 'E6DDC8', ['D4AF6A', '9C89B8', 'E08E79', '7FB7BE', 'C9CBA3', 'A29DB0'], 'E3C68F', 'C9BBDD'),
      v('Silver', true, '14161A', 'F3F5F7', '24272E', 'D9DEE5', ['C0C8D2', '7AA2C8', 'E0A070', '8FC1A9', 'B9A3D0', '9BA3AE'], 'D8DEE6', 'D1C3E2'),
      v('Garnet', true, '1F1216', 'FAF1F0', '34202A', 'EBD6D5', ['E08A8A', 'D4AF6A', '86B5C4', 'B7C68B', 'C7A1D6', 'B09A9E'], 'ECB0B0', 'DCC1E6'),
      v('Pearl', false, '26222F', 'FBF9F4', '4A4458', 'EFEAE0', ['9A7B3F', '6C5A91', 'B8604D', '4F8A91', '8A8C5A', '857F92']),
    ],
  },
];
export const themeSpec = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
const pair = (id) => FONT_PAIRS.find((p) => p.id === id) || FONT_PAIRS[0];

// What every theme shares for the three fills, lines and effect styles a file's shapes may ask for by number.
const FMT = () => ({
  fills: [
    { t: 'solid', c: scheme('phClr') },
    { t: 'grad', lin: { ang: 90, scaled: false }, stops: [{ pos: 0, c: scheme('phClr', [['lumMod', 110000], ['satMod', 105000], ['tint', 67000]]) }, { pos: 100000, c: scheme('phClr', [['lumMod', 105000], ['satMod', 109000], ['tint', 81000]]) }] },
    { t: 'grad', lin: { ang: 90, scaled: false }, stops: [{ pos: 0, c: scheme('phClr', [['satMod', 103000], ['lumMod', 102000], ['tint', 94000]]) }, { pos: 100000, c: scheme('phClr', [['lumMod', 99000], ['satMod', 120000], ['shade', 78000]]) }] },
  ],
  lines: [
    { w: 6350, fill: { t: 'solid', c: scheme('phClr') }, dash: 'solid' },
    { w: 12700, fill: { t: 'solid', c: scheme('phClr') }, dash: 'solid' },
    { w: 19050, fill: { t: 'solid', c: scheme('phClr') }, dash: 'solid' },
  ],
  effects: [{}, {}, { shadow: { blur: 57150, dist: 19050, dir: 90, c: rgb('000000', [['alpha', 63000]]) } }],
  bgFills: [
    { t: 'solid', c: scheme('phClr') },
    { t: 'solid', c: scheme('phClr', [['tint', 95000], ['satMod', 170000]]) },
    { t: 'grad', lin: { ang: 90, scaled: false }, stops: [{ pos: 0, c: scheme('phClr', [['tint', 93000], ['satMod', 150000], ['shade', 98000], ['lumMod', 102000]]) }, { pos: 100000, c: scheme('phClr', [['shade', 63000], ['satMod', 120000]]) }] },
  ],
});

const LIGHT_MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' };
const DARK_MAP = { ...LIGHT_MAP, bg1: 'dk1', tx1: 'lt1', bg2: 'dk2', tx2: 'lt2' };
const solid = (name, m) => ({ t: 'solid', c: scheme(name, m) });
const NO_LINE = { fill: { t: 'none' } };

/** The list levels of body text: size, indent and space before, shrinking with depth, for a slide `k` times the usual height. */
function bodyLevels(k, bullet, first = 28) {
  const sizes = [first, first - 4, first - 8, first - 10, first - 10, first - 10, first - 10, first - 10, first - 10];
  const out = {};
  for (let i = 0; i < 9; i++) {
    out[i + 1] = {
      pr: { marL: Math.round((228600 + 457200 * i) * k), indent: Math.round(-228600 * k), algn: 'l', lnSpc: { pct: 90000 }, spcBef: { pts: Math.round((i === 0 ? 10 : 5) * k * 10) / 10 }, bu: { t: 'char', char: bullet }, buFont: { face: 'Arial' } },
      rp: { sz: Math.max(10, Math.round(sizes[i] * k)), fill: solid('tx1'), font: '+mn-lt' },
    };
  }
  return out;
}
function plainLevels(k, size, opts = {}) {
  const out = {};
  for (let i = 0; i < 9; i++) out[i + 1] = { pr: { marL: Math.round(457200 * i * k), indent: 0, algn: opts.algn || 'l', bu: { t: 'none' } }, rp: { sz: Math.max(8, Math.round((i === 0 ? size : size - 2 * Math.min(i, 3)) * k)), ...(opts.rp || {}) } };
  return out;
}

/**
 * A theme as the things a deck holds: { theme, master, layouts }. Ids are taken from `deck`.
 * `size` is the slide size; everything is placed by fractions of it, so any shape of slide works.
 */
export function buildTheme(deck, themeId, variantIndex = 0, fontPairId = null, size = deck.meta.size) {
  const spec = themeSpec(themeId);
  const variant = spec.variants[variantIndex] || spec.variants[0];
  const fonts = pair(fontPairId || spec.fonts);
  const W = size.w, H = size.h;
  const k = Math.min(H / 6858000, W / 9144000);            // text is sized for a slide 7.5 inches tall
  const X = (f) => Math.round(W * f), Y = (f) => Math.round(H * f);
  const themeId2 = newId(deck, 't'), masterId = newId(deck, 'm');
  const theme = {
    id: themeId2, name: variant.name === spec.name ? spec.name : `${spec.name} ${variant.name}`, insys: { theme: spec.id, variant: spec.variants.indexOf(variant), fonts: fonts.id },
    colors: { ...variant.colors }, fonts: { major: { latin: fonts.major, ea: '', cs: '' }, minor: { latin: fonts.minor, ea: '', cs: '' } }, fmt: FMT(),
  };
  let sid = 1;
  const [tSize, tBold, tAlign, tColor] = spec.title;
  const rect = (name, x, y, w, h, fill, extra = {}) => ({ kind: 'sp', id: ++sid, name, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), geom: { prst: 'rect' }, fill, line: NO_LINE, ...extra });
  const ph = (type, idx, name, x, y, w, h, opts = {}) => {
    const s = { kind: 'sp', id: ++sid, name, ph: { type, ...(idx != null ? { idx } : {}) }, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), geom: { prst: 'rect' }, text: { props: opts.props || {}, lst: opts.lst || {}, paras: [para(opts.text || '')] } };
    if (opts.field) s.text.paras = [{ pr: {}, runs: [{ t: 'fld', type: opts.field, text: opts.text || '', rp: {} }], end: {} }];
    return s;
  };
  const left = spec.deco === 'band-left' ? 0.075 : spec.deco === 'panel-left' ? 0.105 : spec.deco === 'frame' ? 0.085 : 0.066;
  const right = spec.deco === 'frame' ? 0.085 : 0.066;
  const width = 1 - left - right;
  const footY = spec.deco === 'footer-bar' ? 0.905 : 0.925;

  // ---- what the master draws on every slide ----
  const deco = [];
  if (spec.deco === 'band-left') deco.push(rect('Band', 0, 0, X(0.0115), H, solid('accent1')));
  if (spec.deco === 'band-top') deco.push(rect('Band', 0, 0, W, Y(0.022), solid('accent1')));
  if (spec.deco === 'underline') deco.push(rect('Rule', tAlign === 'ctr' ? X(0.5) - X(0.03) : X(left), Y(0.262), X(0.06), Y(0.006), solid('accent1')));
  if (spec.deco === 'corner') deco.push({ ...rect('Corner', W - X(0.085), 0, X(0.085), X(0.085), solid('accent1')), geom: { prst: 'rtTriangle' }, flipH: true, flipV: true });
  if (spec.deco === 'footer-bar') deco.push(rect('Bar', 0, Y(0.972), W, H - Y(0.972), solid('accent1')));
  if (spec.deco === 'panel-left') deco.push(rect('Panel', 0, 0, X(0.045), H, solid('accent1')));
  if (spec.deco === 'frame') deco.push(rect('Frame', X(0.03), Y(0.053), W - 2 * X(0.03), H - 2 * Y(0.053), { t: 'none' }, { line: { fill: solid('accent1'), w: 12700 } }));
  if (spec.deco === 'dots') for (let i = 0; i < 3; i++) deco.push({ ...rect(`Dot ${i + 1}`, X(left) + i * X(0.016), Y(0.085), X(0.0085), X(0.0085), solid(`accent${i + 1}`)), geom: { prst: 'ellipse' } });
  if (spec.deco === 'grid') {
    for (let i = 1; i < 6; i++) deco.push(rect(`Grid ${i}`, 0, Y(i / 6), W, 6350, solid('tx1', [['alpha', 9000]])));
    for (let i = 1; i < 10; i++) deco.push(rect(`Grid ${5 + i}`, X(i / 10), 0, 6350, H, solid('tx1', [['alpha', 9000]])));
  }
  const bg = spec.deco === 'gradient'
    ? { fill: { t: 'grad', lin: { ang: 45, scaled: false }, stops: [{ pos: 0, c: scheme('bg1') }, { pos: 100000, c: scheme('bg2') }] } }
    : { fill: solid('bg1') };

  const titleLevel = { 1: { pr: { algn: tAlign, lnSpc: { pct: 90000 }, bu: { t: 'none' } }, rp: { sz: Math.round(tSize * k), b: tBold, fill: solid(tColor), font: '+mj-lt', ...(spec.id === 'studio' ? { cap: 'all' } : {}) } } };
  const master = {
    id: masterId, themeId: themeId2, name: spec.name, clrMap: variant.dark ? { ...DARK_MAP } : { ...LIGHT_MAP }, bg, layoutIds: [],
    txStyles: { title: titleLevel, body: bodyLevels(k, spec.bullet), other: plainLevels(k, 18, { rp: { fill: solid('tx1'), font: '+mn-lt' } }) },
    shapes: [
      ...deco,
      ph('title', null, 'Title', X(left), Y(0.075), X(width), Y(0.175), { props: { anchor: 'ctr', autofit: 'norm' }, text: 'Click to edit the title style' }),
      ph('body', 1, 'Text', X(left), Y(0.29), X(width), Y(0.595), { props: { autofit: 'norm' }, text: 'Click to edit the text styles' }),
      ph('dt', 2, 'Date', X(left), Y(footY), X(0.2), Y(0.05), { props: { anchor: 'ctr' }, lst: plainLevels(k, 12, { rp: { fill: solid('tx1', [['tint', 75000]]) } }), field: 'datetime1' }),
      ph('ftr', 3, 'Footer', X(0.33), Y(footY), X(0.34), Y(0.05), { props: { anchor: 'ctr' }, lst: plainLevels(k, 12, { algn: 'ctr', rp: { fill: solid('tx1', [['tint', 75000]]) } }) }),
      ph('sldNum', 4, 'Slide Number', X(1 - right - 0.2), Y(footY), X(0.2), Y(0.05), { props: { anchor: 'ctr' }, lst: plainLevels(k, 12, { algn: 'r', rp: { fill: solid('tx1', [['tint', 75000]]) } }), field: 'slidenum', text: '‹#›' }),
    ],
  };

  // ---- the eleven layouts ----
  const layouts = [];
  const foot = () => [
    ph('dt', 10, 'Date', 0, 0, 0, 0, { field: 'datetime1' }), ph('ftr', 11, 'Footer', 0, 0, 0, 0), ph('sldNum', 12, 'Slide Number', 0, 0, 0, 0, { field: 'slidenum', text: '‹#›' }),
  ].map((s) => { delete s.x; delete s.y; delete s.w; delete s.h; delete s.geom; return s; });
  const inherit = (s) => { delete s.x; delete s.y; delete s.w; delete s.h; delete s.geom; return s; };
  const add = (name, type, shapes, extra = {}) => { sid = 1; const made = shapes(); const l = { id: newId(deck, 'l'), masterId, name, type, showMasterSp: true, shapes: made, ...extra }; layouts.push(l); master.layoutIds.push(l.id); };
  const titlePh = () => inherit(ph('title', null, 'Title', 0, 0, 0, 0));
  const noBullet = (size, opts = {}) => plainLevels(k, size, opts);
  const gap = 0.02, colW = (width - gap) / 2;

  add('Title Slide', 'title', () => {
    const big = { 1: { pr: { algn: spec.titleSlide === 'center' ? 'ctr' : 'l' }, rp: { sz: Math.round(Math.max(54, tSize + 14) * k) } } };
    const sub = noBullet(24, { algn: spec.titleSlide === 'center' ? 'ctr' : 'l', rp: { fill: solid('tx1', [['tint', 75000]]) } });
    const out = [];
    if (spec.titleSlide === 'panel') {
      out.push(rect('Panel', 0, 0, X(0.36), H, solid('accent1')));
      out.push(ph('ctrTitle', null, 'Title', X(0.41), Y(0.23), X(0.525), Y(0.32), { props: { anchor: 'b', autofit: 'norm' }, lst: big }));
      out.push(ph('subTitle', 1, 'Subtitle', X(0.41), Y(0.585), X(0.525), Y(0.2), { lst: sub }));
    } else if (spec.titleSlide === 'band-bottom') {
      out.push(rect('Band', 0, Y(0.7), W, H - Y(0.7), solid('accent1')));
      out.push(ph('ctrTitle', null, 'Title', X(left), Y(0.2), X(width), Y(0.42), { props: { anchor: 'b', autofit: 'norm' }, lst: big }));
      out.push(ph('subTitle', 1, 'Subtitle', X(left), Y(0.74), X(width), Y(0.16), { props: { anchor: 'ctr' }, lst: noBullet(24, { rp: { fill: solid('bg1') } }) }));
    } else if (spec.titleSlide === 'left') {
      out.push(rect('Rule', X(left), Y(0.605), X(0.09), Y(0.009), solid('accent1')));
      out.push(ph('ctrTitle', null, 'Title', X(left), Y(0.2), X(0.78), Y(0.37), { props: { anchor: 'b', autofit: 'norm' }, lst: big }));
      out.push(ph('subTitle', 1, 'Subtitle', X(left), Y(0.65), X(0.78), Y(0.19), { lst: sub }));
    } else {
      out.push(rect('Rule', X(0.5) - X(0.04), Y(0.59), X(0.08), Y(0.008), solid('accent1')));
      out.push(ph('ctrTitle', null, 'Title', X(0.125), Y(0.2), X(0.75), Y(0.355), { props: { anchor: 'b', autofit: 'norm' }, lst: big }));
      out.push(ph('subTitle', 1, 'Subtitle', X(0.125), Y(0.635), X(0.75), Y(0.2), { lst: sub }));
    }
    return [...out, ...foot()];
  }, { showMasterSp: spec.deco === 'grid' || spec.deco === 'frame' || spec.deco === 'band-left' || spec.deco === 'footer-bar' });
  add('Title and Content', 'obj', () => [titlePh(), inherit(ph('obj', 1, 'Content', 0, 0, 0, 0)), ...foot()]);
  add('Section Header', 'secHead', () => [
    ph('title', null, 'Title', X(left), Y(0.25), X(width), Y(0.415), { props: { anchor: 'b', autofit: 'norm' }, lst: { 1: { pr: { algn: 'l' }, rp: { sz: Math.round(Math.max(48, tSize + 8) * k) } } } }),
    ph('body', 1, 'Text', X(left), Y(0.67), X(width), Y(0.218), { lst: noBullet(24, { rp: { fill: solid('tx1', [['tint', 75000]]) } }) }), ...foot(),
  ]);
  add('Two Content', 'twoObj', () => [titlePh(), ph('obj', 1, 'Content left', X(left), Y(0.29), X(colW), Y(0.595)), ph('obj', 2, 'Content right', X(left + colW + gap), Y(0.29), X(colW), Y(0.595)), ...foot()]);
  add('Comparison', 'twoTxTwoObj', () => {
    const head = noBullet(22, { rp: { b: true } });
    return [
      titlePh(),
      ph('body', 1, 'Heading left', X(left), Y(0.275), X(colW), Y(0.11), { props: { anchor: 'b' }, lst: head }), ph('obj', 2, 'Content left', X(left), Y(0.395), X(colW), Y(0.49)),
      ph('body', 3, 'Heading right', X(left + colW + gap), Y(0.275), X(colW), Y(0.11), { props: { anchor: 'b' }, lst: head }), ph('obj', 4, 'Content right', X(left + colW + gap), Y(0.395), X(colW), Y(0.49)), ...foot(),
    ];
  });
  add('Title Only', 'titleOnly', () => [titlePh(), ...foot()]);
  add('Blank', 'blank', () => [...foot()]);
  add('Content with Caption', 'objTx', () => [
    ph('title', null, 'Title', X(left), Y(0.075), X(0.3), Y(0.235), { props: { anchor: 'b', autofit: 'norm' }, lst: { 1: { pr: { algn: 'l' }, rp: { sz: Math.round(30 * k) } } } }),
    ph('obj', 1, 'Content', X(left + 0.33), Y(0.1), X(width - 0.33), Y(0.785)),
    ph('body', 2, 'Caption', X(left), Y(0.33), X(0.3), Y(0.555), { lst: noBullet(16) }), ...foot(),
  ]);
  add('Picture with Caption', 'picTx', () => [
    ph('title', null, 'Title', X(left), Y(0.075), X(0.3), Y(0.235), { props: { anchor: 'b', autofit: 'norm' }, lst: { 1: { pr: { algn: 'l' }, rp: { sz: Math.round(30 * k) } } } }),
    ph('pic', 1, 'Picture', X(left + 0.33), Y(0.1), X(width - 0.33), Y(0.785)),
    ph('body', 2, 'Caption', X(left), Y(0.33), X(0.3), Y(0.555), { lst: noBullet(16) }), ...foot(),
  ]);
  add('Quote', 'cust', () => [
    ph('title', null, 'Quote', X(0.14), Y(0.2), X(0.72), Y(0.44), { props: { anchor: 'ctr', autofit: 'norm' }, lst: { 1: { pr: { algn: 'ctr' }, rp: { sz: Math.round(34 * k), b: false, i: true, cap: 'none' } } } }),
    ph('body', 1, 'Who said it', X(0.14), Y(0.67), X(0.72), Y(0.1), { lst: noBullet(18, { algn: 'ctr', rp: { fill: solid('tx1', [['tint', 75000]]) } }) }), ...foot(),
  ]);
  add('Three Columns', 'cust', () => {
    const w3 = (width - 2 * gap) / 3;
    return [titlePh(), ...[0, 1, 2].map((i) => ph('obj', i + 1, `Column ${i + 1}`, X(left + i * (w3 + gap)), Y(0.29), X(w3), Y(0.595), { lst: bodyLevels(k, spec.bullet, 22) })), ...foot()];
  });
  return { theme, master, layouts };
}

/** A new slide on a layout, with the layout's placeholders (not its date, footer and number). */
export function slideFromLayout(deck, layoutId) {
  const layout = deck.layouts[layoutId];
  let sid = 1;
  const shapes = [];
  for (const s of layout ? layout.shapes : []) {
    if (!s.ph || ['dt', 'ftr', 'sldNum', 'hdr'].includes(s.ph.type)) continue;
    const type = s.ph.type || 'obj';
    const shape = { kind: 'sp', id: ++sid, name: `${s.name || 'Placeholder'} ${sid - 1}`, ph: { ...s.ph } };
    if (type !== 'pic') shape.text = textBody([para()]);
    shapes.push(shape);
  }
  return { id: newId(deck, 's'), layoutId, shapes, fileId: deck.meta.nextFileId++ };
}
/** Put a built theme into a deck. */
export function installTheme(deck, built) {
  deck.themes[built.theme.id] = built.theme;
  deck.masters[built.master.id] = built.master;
  for (const l of built.layouts) deck.layouts[l.id] = l;
}
/** A new deck with one title slide. */
export function newDeck({ theme = 'paper', variant = 0, fonts = null, size = null } = {}) {
  const deck = emptyDeck();
  if (size) deck.meta.size = { ...size };
  const k = Math.min(deck.meta.size.h / 6858000, deck.meta.size.w / 9144000);
  deck.meta.defaultText = plainLevels(k, 18, { rp: { fill: solid('tx1'), font: '+mn-lt' } });
  const built = buildTheme(deck, theme, variant, fonts);
  installTheme(deck, built);
  const slide = slideFromLayout(deck, built.layouts[0].id);
  deck.slides[slide.id] = slide;
  deck.order.push(slide.id);
  return deck;
}
/** The layout of a master that best stands in for a layout of another master: same type, else same name, else the second. */
export function similarLayout(deck, master, old) {
  const list = master.layoutIds.map((id) => deck.layouts[id]).filter(Boolean);
  if (!old) return list[1] || list[0];
  return list.find((l) => l.type === old.type && l.name === old.name) || list.find((l) => l.type && l.type !== 'cust' && l.type === old.type) || list.find((l) => l.name === old.name) || list[1] || list[0];
}
/** Give the whole deck another theme: its masters and layouts are replaced, and every slide moves to the layout of the same kind. */
export function applyTheme(deck, themeId, variant = 0, fonts = null) {
  const built = buildTheme(deck, themeId, variant, fonts);
  const oldLayouts = { ...deck.layouts };
  deck.themes = {}; deck.masters = {}; deck.layouts = {};
  installTheme(deck, built);
  for (const id of deck.order) {
    const slide = deck.slides[id];
    slide.layoutId = similarLayout(deck, built.master, oldLayouts[slide.layoutId]).id;
    delete slide.clrMapOvr;
  }
  return built;
}
/** What InSys theme a deck is in, when it is in one: { theme, variant, fonts } or null (a deck from PowerPoint). */
export function themeInUse(deck) {
  const t = Object.values(deck.themes)[0];
  return (t && t.insys) || null;
}
