/// <reference types="jest" />
import { addDays, dayKey } from '../date';
import { DRINKS, getDrink, hydrationLabel, isLight } from '../drinks';
import { COMMON_GOAL_ML, calculateGoal, clampGoal } from '../goal';
import { challenges, hydrationOf, layers, streak, type Entry, type Log } from '../stats';
import { formatAmount, formatNumber, toDisplay } from '../units';

const at = (h: number) => new Date(2026, 11, 6, h, 0, 0).getTime();
const e = (drinkId: string, ml: number, hour = 9): Entry => ({ id: `${drinkId}-${ml}-${hour}`, drinkId, ml, at: at(hour) });

describe('drinks', () => {
  it('has 14 drinks with unique ids, sane presets and hydration', () => {
    expect(DRINKS).toHaveLength(14);
    expect(new Set(DRINKS.map((d) => d.id)).size).toBe(14);
    for (const d of DRINKS) {
      expect(d.hydration).toBeGreaterThan(0);
      expect(d.hydration).toBeLessThanOrEqual(100);
      for (const p of d.presets) expect(p).toBeLessThanOrEqual(d.max);
    }
  });

  it('falls back to water for unknown ids', () => {
    expect(getDrink('nope').id).toBe('water');
  });

  it('labels hydration like the app', () => {
    expect(hydrationLabel(getDrink('water'))).toBe('Pure hydration');
    expect(hydrationLabel(getDrink('juice'))).toBe('Counts as 95% hydration');
  });

  it('knows which colours need dark text', () => {
    expect(isLight('#DCE5F4')).toBe(true);
    expect(isLight('#6B4226')).toBe(false);
  });
});

describe('units', () => {
  it('formats ml with separators and oz with one decimal', () => {
    expect(formatAmount(2000, 'ml')).toBe('2,000ml');
    expect(formatAmount(250, 'oz')).toBe('8.5oz');
    expect(formatNumber(2000, 'oz')).toBe('67.6');
    expect(toDisplay(29.5735, 'oz')).toBe(1);
  });
});

describe('goal', () => {
  it('starts from the common 2,000 ml goal', () => {
    expect(calculateGoal({ sex: null, weightKg: null, activity: 'medium', climate: 'mild' })).toBe(COMMON_GOAL_ML);
  });

  it('adds water for weight, activity and heat', () => {
    const base = calculateGoal({ sex: 'female', weightKg: 60, activity: 'low', climate: 'mild' });
    expect(base).toBe(1900);
    expect(calculateGoal({ sex: 'female', weightKg: 60, activity: 'high', climate: 'hot' })).toBe(3100);
  });

  it('clamps and rounds to 50 ml', () => {
    expect(clampGoal(123)).toBe(1000);
    expect(clampGoal(9999)).toBe(5000);
    expect(clampGoal(2024)).toBe(2000);
  });
});

describe('stats', () => {
  it('weights each drink by its hydration', () => {
    expect(hydrationOf([e('water', 250), e('coffee', 250)])).toBe(250 + 200);
  });

  it('stacks bands bottom-up and merges repeats', () => {
    const l = layers([e('water', 200), e('water', 200), e('juice', 200, 10)], 2000);
    expect(l).toHaveLength(2);
    expect(l[0]).toMatchObject({ start: 0, end: 0.2 });
    expect(l[1].start).toBeCloseTo(0.2);
    expect(l[1].end).toBeCloseTo(0.2 + 0.095);
  });

  it('counts a streak of met goals, including today once met', () => {
    const now = new Date(2026, 11, 6, 18);
    const log: Log = {
      [dayKey(addDays(now, -2))]: [e('water', 2000)],
      [dayKey(addDays(now, -1))]: [e('water', 2100)],
      [dayKey(now)]: [e('water', 500)],
    };
    expect(streak(log, 2000, now)).toBe(2);
    log[dayKey(now)] = [e('water', 2000)];
    expect(streak(log, 2000, now)).toBe(3);
    delete log[dayKey(addDays(now, -1))];
    expect(streak(log, 2000, now)).toBe(1);
  });

  it('scores the three daily challenges', () => {
    const goal = 2000;
    const morning = challenges([e('water', 600, 8), e('water', 500, 11)], goal);
    expect(morning.map((c) => c.done)).toEqual([true, true, false]);
    const withCoffee = challenges([e('coffee', 240, 8), e('water', 2000, 14)], goal);
    expect(withCoffee.map((c) => c.done)).toEqual([false, false, true]);
  });
});

describe('challenge copy', () => {
  it('uses the chosen units', () => {
    const oz = challenges([e('water', 250, 8)], 2000, 'oz');
    expect(oz[1].body).toBe('Drink 16.9oz before noon.');
    expect(oz[1].progress).toBe('8.5/16.9oz');
  });
});
