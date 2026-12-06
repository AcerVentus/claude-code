export type Units = 'ml' | 'oz';

export const ML_PER_OZ = 29.5735;

export function toDisplay(ml: number, units: Units): number {
  if (units === 'ml') return Math.round(ml);
  return Math.round((ml / ML_PER_OZ) * 10) / 10;
}

/** "2,000" for ml, "67.6" for oz. */
export function formatNumber(ml: number, units: Units): string {
  const v = toDisplay(ml, units);
  if (units === 'ml') return v.toLocaleString('en-US');
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

export function formatAmount(ml: number, units: Units): string {
  return `${formatNumber(ml, units)}${units}`;
}
