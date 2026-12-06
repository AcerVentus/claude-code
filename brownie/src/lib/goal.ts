export type Sex = 'female' | 'male';
export type Activity = 'low' | 'medium' | 'high';
export type Climate = 'cool' | 'mild' | 'hot';

export type Profile = {
  sex: Sex | null;
  weightKg: number | null;
  activity: Activity;
  climate: Climate;
};

export const COMMON_GOAL_ML = 2000;
export const MIN_GOAL_ML = 1000;
export const MAX_GOAL_ML = 5000;

export const ACTIVITY_LABEL: Record<Activity, string> = {
  low: 'Low activity',
  medium: 'Medium activity',
  high: 'High activity',
};

export const CLIMATE_LABEL: Record<Climate, string> = {
  cool: 'Cool weather',
  mild: 'Mild weather',
  hot: 'Hot weather',
};

const ACTIVITY_ML: Record<Activity, number> = { low: 0, medium: 350, high: 700 };
const CLIMATE_ML: Record<Climate, number> = { cool: -150, mild: 0, hot: 500 };

export function clampGoal(ml: number): number {
  return Math.min(MAX_GOAL_ML, Math.max(MIN_GOAL_ML, Math.round(ml / 50) * 50));
}

/**
 * About 33 ml per kg of body weight, adjusted for sex, activity and
 * temperature, rounded to 50 ml. With no weight it starts from the
 * common 2,000 ml goal.
 */
export function calculateGoal(p: Profile): number {
  const base = p.weightKg ? p.weightKg * 33 : COMMON_GOAL_ML - ACTIVITY_ML.medium;
  const sex = p.sex === 'male' ? 150 : p.sex === 'female' ? -100 : 0;
  return clampGoal(base + sex + ACTIVITY_ML[p.activity] + CLIMATE_ML[p.climate]);
}
