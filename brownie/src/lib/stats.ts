import { addDays, dayKey } from './date';
import { getDrink } from './drinks';
import { formatAmount, formatNumber, type Units } from './units';

export type Entry = { id: string; drinkId: string; ml: number; at: number };
export type Log = Record<string, Entry[]>;

/** Millilitres that count toward the goal. */
export function hydrationOf(entries: Entry[]): number {
  return entries.reduce((sum, e) => sum + (e.ml * getDrink(e.drinkId).hydration) / 100, 0);
}

/**
 * Days in a row the goal was met, ending today if today is already met,
 * otherwise ending yesterday (today is still in progress).
 */
export function streak(log: Log, goalMl: number, now: Date = new Date()): number {
  let count = 0;
  let d = now;
  if (hydrationOf(log[dayKey(d)] ?? []) >= goalMl) count++;
  d = addDays(d, -1);
  while (hydrationOf(log[dayKey(d)] ?? []) >= goalMl) {
    count++;
    d = addDays(d, -1);
  }
  return count;
}

export type Challenge = {
  id: string;
  title: string;
  body: string;
  done: boolean;
  progress: string;
};

export function challenges(entries: Entry[], goalMl: number, units: Units = 'ml'): Challenge[] {
  const total = hydrationOf(entries);
  const caffeinated = entries.some((e) => getDrink(e.drinkId).caffeine);
  const beforeNoon = entries
    .filter((e) => new Date(e.at).getHours() < 12)
    .reduce((s, e) => s + e.ml, 0);
  const half = goalMl / 2;
  return [
    {
      id: 'caffeine-free',
      title: 'Caffeine-Free Capy',
      body: 'Reach half your goal without any caffeine.',
      done: !caffeinated && total >= half,
      progress: caffeinated ? 'Caffeine logged today' : `${Math.min(100, Math.round((total / half) * 100))}%`,
    },
    {
      id: 'early-sipper',
      title: 'Early Sipper',
      body: `Drink ${formatAmount(500, units)} before noon.`,
      done: beforeNoon >= 500,
      progress: `${formatNumber(Math.min(500, beforeNoon), units)}/${formatAmount(500, units)}`,
    },
    {
      id: 'goal-getter',
      title: 'Goal Getter',
      body: 'Hit your daily goal.',
      done: total >= goalMl,
      progress: `${Math.min(100, Math.round((total / goalMl) * 100))}%`,
    },
  ];
}

export type Layer = { color: string; start: number; end: number };

/**
 * Stacks today's drinks bottom-up as fractions of the goal (0–1),
 * so the home screen can fill the capybara like a glass.
 */
export function layers(entries: Entry[], goalMl: number): Layer[] {
  const out: Layer[] = [];
  let at = 0;
  for (const e of entries) {
    const h = (e.ml * getDrink(e.drinkId).hydration) / 100 / goalMl;
    if (h <= 0) continue;
    const color = getDrink(e.drinkId).color;
    const prev = out[out.length - 1];
    // Merge consecutive drinks of the same colour into one band.
    if (prev && prev.color === color) prev.end = at + h;
    else out.push({ color, start: at, end: at + h });
    at += h;
  }
  return out;
}
