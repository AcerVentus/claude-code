export type VesselKind = 'glass' | 'straw' | 'mug' | 'cup' | 'can' | 'stem';
export type DrinkCategory = 'water' | 'tea' | 'coffee' | 'fruit' | 'alcohol' | 'other';

export type Drink = {
  id: string;
  name: string;
  /** Short label under the icon on the home screen. */
  short: string;
  color: string;
  /** How much of each millilitre counts toward the goal, 0–100. */
  hydration: number;
  vessel: VesselKind;
  category: DrinkCategory;
  caffeine: boolean;
  /** Quick-pick amounts in ml. */
  presets: [number, number, number];
  /** Largest amount the vessel holds, in ml. */
  max: number;
  defaultOn: boolean;
};

export const DRINKS: Drink[] = [
  { id: 'water', name: 'Water', short: 'Water', color: '#2EC4DA', hydration: 100, vessel: 'glass', category: 'water', caffeine: false, presets: [150, 250, 350], max: 500, defaultOn: true },
  { id: 'sparkling', name: 'Sparkling water', short: 'Sparkling', color: '#8FDDEB', hydration: 100, vessel: 'glass', category: 'water', caffeine: false, presets: [150, 250, 330], max: 500, defaultOn: false },
  { id: 'coconut', name: 'Coconut water', short: 'Coconut', color: '#EDE6CF', hydration: 100, vessel: 'straw', category: 'water', caffeine: false, presets: [200, 250, 330], max: 500, defaultOn: false },
  { id: 'green_tea', name: 'Green tea', short: 'Green tea', color: '#7CC444', hydration: 95, vessel: 'mug', category: 'tea', caffeine: true, presets: [150, 250, 350], max: 400, defaultOn: true },
  { id: 'black_tea', name: 'Black tea', short: 'Tea', color: '#B8642F', hydration: 90, vessel: 'mug', category: 'tea', caffeine: true, presets: [150, 250, 350], max: 400, defaultOn: false },
  { id: 'herbal_tea', name: 'Herbal tea', short: 'Herbal', color: '#E6B33C', hydration: 100, vessel: 'mug', category: 'tea', caffeine: false, presets: [150, 250, 350], max: 400, defaultOn: false },
  { id: 'coffee', name: 'Coffee', short: 'Coffee', color: '#6B4226', hydration: 80, vessel: 'cup', category: 'coffee', caffeine: true, presets: [120, 240, 350], max: 400, defaultOn: true },
  { id: 'latte', name: 'Latte', short: 'Latte', color: '#C9A27C', hydration: 85, vessel: 'cup', category: 'coffee', caffeine: true, presets: [240, 350, 470], max: 500, defaultOn: false },
  { id: 'juice', name: 'Juice', short: 'Juice', color: '#F7A21B', hydration: 95, vessel: 'straw', category: 'fruit', caffeine: false, presets: [250, 350, 500], max: 500, defaultOn: true },
  { id: 'smoothie', name: 'Smoothie', short: 'Smoothie', color: '#F06A8E', hydration: 80, vessel: 'straw', category: 'fruit', caffeine: false, presets: [250, 350, 500], max: 500, defaultOn: true },
  { id: 'milk', name: 'Milk', short: 'Milk', color: '#DCE5F4', hydration: 90, vessel: 'glass', category: 'other', caffeine: false, presets: [150, 250, 350], max: 500, defaultOn: true },
  { id: 'soda', name: 'Soda', short: 'Soda', color: '#E5484D', hydration: 85, vessel: 'can', category: 'other', caffeine: true, presets: [250, 330, 500], max: 500, defaultOn: true },
  { id: 'beer', name: 'Beer', short: 'Beer', color: '#F2B632', hydration: 60, vessel: 'glass', category: 'alcohol', caffeine: false, presets: [250, 330, 500], max: 500, defaultOn: false },
  { id: 'wine', name: 'Wine', short: 'Wine', color: '#9E2B4A', hydration: 40, vessel: 'stem', category: 'alcohol', caffeine: false, presets: [125, 175, 250], max: 300, defaultOn: false },
];

export const CATEGORIES: { id: DrinkCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'water', label: 'Water' },
  { id: 'tea', label: 'Tea' },
  { id: 'coffee', label: 'Coffee' },
  { id: 'fruit', label: 'Fruit' },
  { id: 'alcohol', label: 'Alcohol' },
  { id: 'other', label: 'Other' },
];

const byId = new Map(DRINKS.map((d) => [d.id, d]));

export function getDrink(id: string | undefined | null): Drink {
  return (id && byId.get(id)) || DRINKS[0];
}

export function hydrationLabel(d: Drink): string {
  return d.hydration >= 100 ? 'Pure hydration' : `Counts as ${d.hydration}% hydration`;
}

export function drinkSubtitle(d: Drink): string {
  if (d.hydration >= 100) return 'Pure hydration';
  if (d.caffeine) return 'Has caffeine';
  if (d.category === 'alcohol') return 'Dehydrating';
  return 'Mostly water';
}

/** Light drink colours need dark text on top of them. */
export function isLight(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 186;
}
