/**
 * Float physics for the welcome screen. Every function here is a worklet so
 * it runs on the UI thread inside useFrameCallback; they are plain functions
 * too, so the unit tests can call them directly.
 *
 * Gravity comes from Reanimated's GRAVITY sensor, which reports the same
 * axes on iOS and Android (Android values are negated to match iOS): the
 * vector points toward the ground, x to the right of the screen, y to its
 * top and z out of the screen.
 */

export const DEG = Math.PI / 180;

export const TUNING = {
  /** Acceleration (px/s²) at a tilt of 90°; scaled by sin(tilt). */
  accel: 2400,
  /** Water drag, per second. Higher stops sooner. */
  drag: 1.5,
  /** Tilt under this is hand wobble and is ignored. */
  deadzone: 3 * DEG,
  /** After the dead zone, tilt eases in over this range. */
  easeIn: 6 * DEG,
  /** Smoothing of the tilt reading, seconds. */
  tiltSmoothing: 0.12,
  /** "Level" follows how the phone is held over about this long, seconds. */
  levelFollow: 10,
  /** Fraction of speed kept after bouncing off a wall. */
  restitution: 0.45,
  /** Impact speed (px/s) above which the float squashes against the wall. */
  hardHit: 260,
  /** Lean, in radians, at full speed; never more than this. */
  maxLean: 30 * DEG,
  /** Speed (px/s) that gives the full lean. */
  leanSpeed: 520,
  leanSmoothing: 0.25,
  /** Pull toward a held finger, px/s². */
  touchAccel: 1400,
  /** Below this speed with no push the float settles completely. */
  restSpeed: 4,
  maxSpeed: 1400,
};

export type Vec3 = { x: number; y: number; z: number };

export type FloatState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Smoothed, dead-zoned tilt input in radians. */
  tiltX: number;
  tiltY: number;
  /** "Level" baseline angles. */
  basePitch: number;
  baseRoll: number;
  hasBase: boolean;
  lean: number;
  /** Distance travelled since the last ripple. */
  rippleDist: number;
};

export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

export type Touch = { active: boolean; x: number; y: number };

export type StepResult = {
  /** -1 left wall, 1 right wall, 0 none. Only set for hard hits. */
  hitX: number;
  /** -1 top wall, 1 bottom wall, 0 none. Only set for hard hits. */
  hitY: number;
  /** 0–1, how hard the hit was. */
  hitStrength: number;
  /** True when a ripple should be dropped behind the float this frame. */
  ripple: boolean;
  speed: number;
};

export function createFloatState(x: number, y: number): FloatState {
  'worklet';
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    tiltX: 0,
    tiltY: 0,
    basePitch: 0,
    baseRoll: 0,
    hasBase: false,
    lean: 0,
    rippleDist: 0,
  };
}

/** Pitch and roll of the phone, in radians, from a gravity vector. */
export function anglesFromGravity(g: Vec3): { pitch: number; roll: number } {
  'worklet';
  // Pitch: 0 flat on its back, 90° upright, more than 90° tipped toward you.
  const pitch = Math.atan2(-g.y, -g.z);
  // Roll: negative when the left edge is lower.
  const roll = Math.atan2(g.x, Math.sqrt(g.y * g.y + g.z * g.z));
  return { pitch, roll };
}

/** Smallest signed difference a − b between two angles. */
export function angleDiff(a: number, b: number): number {
  'worklet';
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Drops hand wobble, then eases the tilt in so it never jumps. */
export function shapeTilt(angle: number): number {
  'worklet';
  const mag = Math.abs(angle) - TUNING.deadzone;
  if (mag <= 0) return 0;
  const t = Math.min(1, mag / TUNING.easeIn);
  const ease = t * t * (3 - 2 * t);
  return Math.sign(angle) * mag * ease;
}

function approach(current: number, target: number, dt: number, tau: number): number {
  'worklet';
  return current + (target - current) * (1 - Math.exp(-dt / tau));
}

/**
 * Advances the float by dt seconds. Mutates and returns facts about the
 * frame (wall hits, whether to drop a ripple).
 */
export function stepFloat(
  s: FloatState,
  gravity: Vec3 | null,
  touch: Touch,
  bounds: Bounds,
  dtRaw: number,
): StepResult {
  'worklet';
  // A long pause (app in background) should not launch the float.
  const dt = Math.min(Math.max(dtRaw, 0), 1 / 20);

  // --- Tilt input ---
  let targetX = 0;
  let targetY = 0;
  const hasGravity =
    gravity !== null && gravity.x * gravity.x + gravity.y * gravity.y + gravity.z * gravity.z > 1;
  if (hasGravity && gravity) {
    const { pitch, roll } = anglesFromGravity(gravity);
    if (!s.hasBase) {
      s.basePitch = pitch;
      s.baseRoll = roll;
      s.hasBase = true;
    } else {
      // Level slowly follows the hand, so sitting up or lying down re-levels.
      const k = 1 - Math.exp(-dt / TUNING.levelFollow);
      s.basePitch += angleDiff(pitch, s.basePitch) * k;
      s.baseRoll += angleDiff(roll, s.baseRoll) * k;
    }
    targetX = shapeTilt(angleDiff(roll, s.baseRoll));
    targetY = shapeTilt(angleDiff(pitch, s.basePitch));
  }
  s.tiltX = approach(s.tiltX, targetX, dt, TUNING.tiltSmoothing);
  s.tiltY = approach(s.tiltY, targetY, dt, TUNING.tiltSmoothing);

  // Rolls downhill: left edge down -> left; top away (pitch falls) -> up.
  let ax = Math.sin(s.tiltX) * TUNING.accel;
  let ay = Math.sin(s.tiltY) * TUNING.accel;

  if (touch.active) {
    const dx = touch.x - s.x;
    const dy = touch.y - s.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > 1) {
      const pull = TUNING.touchAccel * Math.min(1, dist / 140);
      ax += (dx / dist) * pull;
      ay += (dy / dist) * pull;
    }
  }

  // --- Integrate with water drag ---
  s.vx += ax * dt;
  s.vy += ay * dt;
  const damp = Math.exp(-TUNING.drag * dt);
  s.vx *= damp;
  s.vy *= damp;

  let speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  if (speed > TUNING.maxSpeed) {
    s.vx = (s.vx / speed) * TUNING.maxSpeed;
    s.vy = (s.vy / speed) * TUNING.maxSpeed;
    speed = TUNING.maxSpeed;
  }
  const pushing = Math.abs(ax) > 1 || Math.abs(ay) > 1;
  if (!pushing && speed < TUNING.restSpeed) {
    s.vx = 0;
    s.vy = 0;
    speed = 0;
  }

  s.x += s.vx * dt;
  s.y += s.vy * dt;

  // --- Walls: bounce softly, stay fully on screen ---
  let hitX = 0;
  let hitY = 0;
  let impact = 0;
  if (s.x < bounds.minX) {
    s.x = bounds.minX;
    if (s.vx < 0) {
      if (-s.vx > TUNING.hardHit) {
        hitX = -1;
        impact = Math.max(impact, -s.vx);
      }
      s.vx = -s.vx * TUNING.restitution;
    }
  } else if (s.x > bounds.maxX) {
    s.x = bounds.maxX;
    if (s.vx > 0) {
      if (s.vx > TUNING.hardHit) {
        hitX = 1;
        impact = Math.max(impact, s.vx);
      }
      s.vx = -s.vx * TUNING.restitution;
    }
  }
  if (s.y < bounds.minY) {
    s.y = bounds.minY;
    if (s.vy < 0) {
      if (-s.vy > TUNING.hardHit) {
        hitY = -1;
        impact = Math.max(impact, -s.vy);
      }
      s.vy = -s.vy * TUNING.restitution;
    }
  } else if (s.y > bounds.maxY) {
    s.y = bounds.maxY;
    if (s.vy > 0) {
      if (s.vy > TUNING.hardHit) {
        hitY = 1;
        impact = Math.max(impact, s.vy);
      }
      s.vy = -s.vy * TUNING.restitution;
    }
  }

  // --- Lean like a boat turning, around the float's centre ---
  const leanTarget =
    Math.max(-1, Math.min(1, s.vx / TUNING.leanSpeed)) * TUNING.maxLean;
  s.lean = approach(s.lean, leanTarget, dt, TUNING.leanSmoothing);

  // --- Ripples: only while moving; faster drops them closer together ---
  let ripple = false;
  if (speed > 30) {
    s.rippleDist += speed * dt;
    const spacing = 46 - Math.min(26, speed / 30);
    if (s.rippleDist >= spacing) {
      s.rippleDist = 0;
      ripple = true;
    }
  } else {
    s.rippleDist = 0;
  }

  return {
    hitX,
    hitY,
    hitStrength: Math.min(1, impact / 900),
    ripple,
    speed,
  };
}

/** Points on a slightly wobbly ring, as an SVG path. */
export function wobblyRing(
  cx: number,
  cy: number,
  r: number,
  seed: number,
  wobble: number,
  points = 28,
): string {
  'worklet';
  let d = '';
  for (let i = 0; i <= points; i++) {
    const a = (i / points) * Math.PI * 2;
    const k =
      1 +
      wobble * Math.sin(3 * a + seed) +
      wobble * 0.6 * Math.sin(5 * a + seed * 1.7);
    const x = cx + Math.cos(a) * r * k;
    const y = cy + Math.sin(a) * r * k;
    d += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
  }
  return d + 'Z';
}
