import React from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  SensorType,
  useAnimatedProps,
  useAnimatedSensor,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, Path, RadialGradient, Stop } from 'react-native-svg';
import { CapyFloat } from '@/components/art/CapyFloat';
import {
  type Bounds,
  type Touch,
  createFloatState,
  stepFloat,
  wobblyRing,
} from '@/lib/physics';

const AnimatedPath = Animated.createAnimatedComponent(Path);

const RIPPLES = 16;
const RIPPLE_LIFE = 1.7;

type Ripple = { x: number; y: number; t: number; s: number; seed: number };

const DEAD: Ripple = { x: 0, y: 0, t: -100, s: 0, seed: 0 };

/** Float radius as a fraction of the character image size. */
const FLOAT_R = 88 / 200;

/** Spreads fast, then slows; fades as it grows. */
function rippleShape(age: number, strength: number, baseR: number) {
  'worklet';
  const p = age / RIPPLE_LIFE;
  const ease = 1 - Math.pow(1 - p, 3);
  const r = baseR * 0.7 + (40 + 70 * strength) * ease;
  const fade = Math.pow(1 - p, 1.6) * (0.35 + 0.65 * strength);
  return { r, fade };
}

function RippleRing({
  index,
  ripples,
  clock,
  baseR,
}: {
  index: number;
  ripples: SharedValue<Ripple[]>;
  clock: SharedValue<number>;
  baseR: number;
}) {
  // Each worklet reads `ripples` and `clock` directly so Reanimated
  // subscribes to them; a shared helper would hide them in its closure.
  const edge = useAnimatedProps(() => {
    const rp = ripples.value[index];
    const age = clock.value - rp.t;
    if (age < 0 || age > RIPPLE_LIFE) return { d: 'M0 0', strokeOpacity: 0 };
    const g = rippleShape(age, rp.s, baseR);
    return { d: wobblyRing(rp.x, rp.y, g.r, rp.seed, 0.025), strokeOpacity: 0.75 * g.fade };
  });
  const band = useAnimatedProps(() => {
    const rp = ripples.value[index];
    const age = clock.value - rp.t;
    if (age < 0 || age > RIPPLE_LIFE) return { d: 'M0 0', strokeOpacity: 0 };
    const g = rippleShape(age, rp.s, baseR);
    return {
      d: wobblyRing(rp.x, rp.y, Math.max(1, g.r - 4), rp.seed + 0.6, 0.03),
      strokeOpacity: 0.4 * g.fade,
    };
  });
  return (
    <>
      <AnimatedPath animatedProps={band} stroke="#0D5DAF" strokeWidth={6} fill="none" />
      <AnimatedPath animatedProps={edge} stroke="#FFFFFF" strokeWidth={2} fill="none" />
    </>
  );
}

function Foam({ clock }: { clock: SharedValue<number> }) {
  const outer = useAnimatedProps(() => ({
    d: wobblyRing(100, 100, 91, clock.value * 1.6, 0.012, 40),
  }));
  const inner = useAnimatedProps(() => ({
    d: wobblyRing(100, 100, 89.5, clock.value * -1.2 + 2, 0.01, 40),
  }));
  return (
    <Svg width="100%" height="100%" viewBox="0 0 200 200" style={StyleSheet.absoluteFill}>
      <AnimatedPath animatedProps={outer} stroke="#FFFFFF" strokeOpacity={0.3} strokeWidth={6} fill="none" />
      <AnimatedPath animatedProps={inner} stroke="#FFFFFF" strokeOpacity={0.9} strokeWidth={2} fill="none" />
    </Svg>
  );
}

export type FloatSim = ReturnType<typeof useFloatSim>;

/**
 * The welcome screen's toy: Brownie on a donut float that rolls downhill
 * when you tilt the phone, bounces off the edges, leans into turns and
 * leaves ripples. Press and hold the water to pull it toward your finger.
 * All physics runs on the UI thread.
 */
export function useFloatSim({
  width,
  top,
  bottom,
  size,
}: {
  width: number;
  /** Lowest y the float may reach upward (below the status bar). */
  top: number;
  /** Highest y the float may reach downward (above the button). */
  bottom: number;
  size: number;
}) {
  const r = size * FLOAT_R;
  const margin = 6;
  const bounds: Bounds = {
    minX: r + margin,
    maxX: width - r - margin,
    minY: top + r + margin,
    maxY: Math.max(top + r + margin, bottom - r - margin),
  };
  const startY = (bounds.minY + bounds.maxY) / 2;

  const gravity = useAnimatedSensor(SensorType.GRAVITY, { interval: 'auto' });
  const state = useSharedValue(createFloatState(width / 2, startY));
  const touch = useSharedValue<Touch>({ active: false, x: 0, y: 0 });
  const x = useSharedValue(width / 2);
  const y = useSharedValue(startY);
  const lean = useSharedValue(0);
  const clock = useSharedValue(0);
  const squash = useSharedValue(1);
  const squashAxis = useSharedValue(0); // -1/1 = side walls, -2/2 = top/bottom
  const ripples = useSharedValue<Ripple[]>(Array.from({ length: RIPPLES }, () => DEAD));
  const nextRipple = useSharedValue(0);
  const boundsSv = useSharedValue(bounds);

  React.useEffect(() => {
    boundsSv.value = bounds;
  }, [bounds.minX, bounds.maxX, bounds.minY, bounds.maxY]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrameCallback((frame) => {
    'worklet';
    const dt = (frame.timeSincePreviousFrame ?? 16) / 1000;
    clock.value = frame.timeSinceFirstFrame / 1000;
    const g = gravity.isAvailable ? gravity.sensor.value : null;
    // Copy, step, write back: nested worklets can't assign to outer locals
    // on the UI runtime, so no closures here.
    const st = { ...state.value };
    const res = stepFloat(st, g, touch.value, boundsSv.value, dt);
    state.value = st;
    const sx = st.x;
    const sy = st.y;
    const vx = st.vx;
    const vy = st.vy;
    lean.value = st.lean;
    x.value = sx;
    y.value = sy;

    if (res.hitX !== 0 || res.hitY !== 0) {
      squashAxis.value = res.hitX !== 0 ? res.hitX : res.hitY * 2;
      const amount = 1 - 0.05 * Math.max(0.45, res.hitStrength);
      squash.value = withSequence(
        withTiming(amount, { duration: 70 }),
        withSpring(1, { damping: 6, stiffness: 320, mass: 0.6 }),
      );
    }

    if (res.ripple && res.speed > 0) {
      const back = r * 0.55;
      const i = nextRipple.value;
      nextRipple.value = (i + 1) % RIPPLES;
      const strength = Math.min(1, res.speed / 520);
      const now = clock.value;
      const speed = res.speed;
      const list = ripples.value.slice();
      list[i] = {
        x: sx - (vx / speed) * back,
        y: sy - (vy / speed) * back,
        t: now,
        s: strength,
        seed: (now * 7.3) % 6.28,
      };
      ripples.value = list;
    }
  });

  const pan = usePanGesture({
    minDistance: 0,
    onBegin: (e) => {
      'worklet';
      touch.set({ active: true, x: e.x, y: e.y });
    },
    onUpdate: (e) => {
      'worklet';
      touch.set({ active: true, x: e.x, y: e.y });
    },
    onFinalize: () => {
      'worklet';
      touch.set({ active: false, x: 0, y: 0 });
    },
  });

  return { x, y, lean, clock, squash, squashAxis, ripples, pan, r, size };
}

/** Soft shadow on the pool floor, a little down and to the right. */
export function FloatShadow({ sim }: { sim: FloatSim }) {
  const { x, y, size } = sim;
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.value - size / 2 + size * 0.07 },
      { translateY: y.value - size / 2 + size * 0.1 },
    ],
  }));
  return (
    <Animated.View pointerEvents="none" style={[styles.abs, { width: size, height: size }, style]}>
      <Svg width={size} height={size} viewBox="0 0 200 200">
        <Defs>
          <RadialGradient id="floatShadow" cx="50%" cy="50%" r="50%">
            <Stop offset="0.55" stopColor="#06306A" stopOpacity="0.32" />
            <Stop offset="1" stopColor="#06306A" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Circle cx={100} cy={100} r={100} fill="url(#floatShadow)" />
      </Svg>
    </Animated.View>
  );
}

/** Ripples on the surface, then the float itself, with a touch area. */
export function FloatSurface({ sim, width, height }: { sim: FloatSim; width: number; height: number }) {
  const { x, y, lean, clock, squash, squashAxis, ripples, pan, r, size } = sim;

  const floatStyle = useAnimatedStyle(() => {
    const t = clock.value;
    const bob = Math.sin(t * 1.9) * 2.2;
    const rock = Math.sin(t * 1.25) * 1.6 * (Math.PI / 180);
    const s = squash.value;
    const axis = squashAxis.value;
    const onX = Math.abs(axis) === 1;
    const side = Math.sign(axis);
    // Squash against the wall: compress toward it, bulge the other way a bit.
    const sxScale = onX ? s : 1 + (1 - s) * 0.5;
    const syScale = onX ? 1 + (1 - s) * 0.5 : s;
    const shift = (1 - s) * r;
    return {
      transform: [
        { translateX: x.value - size / 2 + (onX ? side * shift : 0) },
        { translateY: y.value - size / 2 + bob + (!onX ? side * shift : 0) },
        { scaleX: sxScale },
        { scaleY: syScale },
        { rotate: `${lean.value + rock}rad` },
        { scale: 1 + Math.sin(t * 1.9 + 1) * 0.006 },
      ],
    };
  });

  return (
    <GestureDetector gesture={pan}>
      <View style={StyleSheet.absoluteFill} collapsable={false}>
        <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
          {Array.from({ length: RIPPLES }, (_, i) => (
            <RippleRing key={i} index={i} ripples={ripples} clock={clock} baseR={r} />
          ))}
        </Svg>
        <Animated.View pointerEvents="none" style={[styles.abs, { width: size, height: size }, floatStyle]}>
          <Foam clock={clock} />
          <CapyFloat size={size} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  abs: { position: 'absolute', left: 0, top: 0 },
});
