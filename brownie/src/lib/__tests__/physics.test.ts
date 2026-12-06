/// <reference types="jest" />
import {
  DEG,
  TUNING,
  angleDiff,
  anglesFromGravity,
  createFloatState,
  shapeTilt,
  stepFloat,
  type Vec3,
} from '../physics';

const G = 9.81;
const bounds = { minX: 100, maxX: 300, minY: 150, maxY: 700 };
const noTouch = { active: false, x: 0, y: 0 };

/** Gravity for a phone held at `pitch` (90° = upright) and `roll` (negative = left edge down). */
function gravity(pitchDeg: number, rollDeg: number): Vec3 {
  const p = pitchDeg * DEG;
  const r = rollDeg * DEG;
  // Matches Reanimated's GRAVITY axes: points toward the ground.
  return { x: G * Math.sin(r), y: -G * Math.sin(p) * Math.cos(r), z: -G * Math.cos(p) * Math.cos(r) };
}

function run(seconds: number, g: (t: number) => Vec3 | null, s = createFloatState(200, 400)) {
  let hits = 0;
  let ripples = 0;
  for (let t = 0; t < seconds; t += 1 / 60) {
    const r = stepFloat(s, g(t), noTouch, bounds, 1 / 60);
    if (r.hitX || r.hitY) hits++;
    if (r.ripple) ripples++;
  }
  return { s, hits, ripples };
}

describe('anglesFromGravity', () => {
  it('reads an upright phone as 90° pitch, no roll', () => {
    const { pitch, roll } = anglesFromGravity(gravity(90, 0));
    expect(pitch / DEG).toBeCloseTo(90, 5);
    expect(roll / DEG).toBeCloseTo(0, 5);
  });

  it('reads a phone flat on its back as 0° pitch', () => {
    expect(anglesFromGravity(gravity(0, 0)).pitch / DEG).toBeCloseTo(0, 5);
  });

  it('reads left edge down as negative roll', () => {
    expect(anglesFromGravity(gravity(60, -20)).roll / DEG).toBeCloseTo(-20, 5);
  });
});

describe('angleDiff', () => {
  it('wraps across ±180°', () => {
    expect(angleDiff(179 * DEG, -179 * DEG) / DEG).toBeCloseTo(-2, 5);
  });
});

describe('shapeTilt', () => {
  it('ignores hand wobble under 3°', () => {
    expect(shapeTilt(2.9 * DEG)).toBe(0);
    expect(shapeTilt(-2.9 * DEG)).toBe(0);
  });

  it('eases in after the dead zone and keeps the sign', () => {
    const a = shapeTilt(4 * DEG);
    const b = shapeTilt(20 * DEG);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(1 * DEG);
    expect(b).toBeCloseTo(17 * DEG, 5);
    expect(shapeTilt(-20 * DEG)).toBeCloseTo(-b, 10);
  });
});

describe('stepFloat', () => {
  it('stays exactly where it is when held level', () => {
    const { s, ripples } = run(3, () => gravity(70, 0));
    expect(s.x).toBe(200);
    expect(s.y).toBe(400);
    expect(ripples).toBe(0);
  });

  it('treats the starting angle as level, not flat on a table', () => {
    // Held at 45°, never moved.
    const { s } = run(2, () => gravity(45, 0));
    expect(s.x).toBe(200);
    expect(s.y).toBe(400);
  });

  it('rolls left when the left edge goes down', () => {
    const { s } = run(0.6, (t) => (t < 0.05 ? gravity(70, 0) : gravity(70, -15)));
    expect(s.x).toBeLessThan(200);
    expect(Math.abs(s.y - 400)).toBeLessThan(1);
  });

  it('rolls up when the top tips away and down when it tips toward you', () => {
    const away = run(0.6, (t) => (t < 0.05 ? gravity(70, 0) : gravity(55, 0))).s;
    expect(away.y).toBeLessThan(400);
    const toward = run(0.6, (t) => (t < 0.05 ? gravity(70, 0) : gravity(85, 0))).s;
    expect(toward.y).toBeGreaterThan(400);
  });

  it('speeds up smoothly rather than jumping', () => {
    const s = createFloatState(200, 400);
    stepFloat(s, gravity(70, 0), noTouch, bounds, 1 / 60);
    stepFloat(s, gravity(70, -20), noTouch, bounds, 1 / 60);
    const v1 = Math.abs(s.vx);
    for (let i = 0; i < 20; i++) stepFloat(s, gravity(70, -20), noTouch, bounds, 1 / 60);
    expect(v1).toBeLessThan(Math.abs(s.vx) / 5);
  });

  it('coasts to a stop after the phone is levelled again', () => {
    const s = createFloatState(200, 400);
    run(0.4, (t) => (t < 0.05 ? gravity(70, 0) : gravity(70, -15)), s);
    expect(Math.abs(s.vx)).toBeGreaterThan(50);
    run(6, () => gravity(70, 0), s);
    expect(s.vx).toBe(0);
    expect(s.vy).toBe(0);
  });

  it('never leaves the bounds and bounces off walls', () => {
    const { s, hits } = run(4, (t) => (t < 0.05 ? gravity(70, 0) : gravity(70, -35)));
    expect(s.x).toBeGreaterThanOrEqual(bounds.minX);
    expect(s.x).toBe(bounds.minX);
    expect(hits).toBeGreaterThan(0);
  });

  it('re-levels slowly to how the phone is held', () => {
    const s = createFloatState(200, 400);
    run(0.1, () => gravity(70, 0), s);
    run(30, () => gravity(70, -10), s);
    expect(s.baseRoll / DEG).toBeCloseTo(-10, 0);
  });

  it('leans into horizontal motion, never past 30°', () => {
    const { s } = run(1.5, (t) => (t < 0.05 ? gravity(70, 0) : gravity(70, 30)));
    expect(Math.abs(s.lean)).toBeLessThanOrEqual(TUNING.maxLean + 1e-9);
  });

  it('drops ripples only while moving', () => {
    const moving = run(1, (t) => (t < 0.05 ? gravity(70, 0) : gravity(70, -20)));
    expect(moving.ripples).toBeGreaterThanOrEqual(2);
  });

  it('drifts toward a held finger', () => {
    const s = createFloatState(200, 400);
    for (let i = 0; i < 60; i++) stepFloat(s, null, { active: true, x: 120, y: 200 }, bounds, 1 / 60);
    expect(s.x).toBeLessThan(200);
    expect(s.y).toBeLessThan(400);
  });

  it('ignores a long pause instead of launching the float', () => {
    const s = createFloatState(200, 400);
    stepFloat(s, gravity(70, 0), noTouch, bounds, 1 / 60);
    stepFloat(s, gravity(70, -20), noTouch, bounds, 5);
    expect(Math.abs(s.x - 200)).toBeLessThan(5);
  });
});
