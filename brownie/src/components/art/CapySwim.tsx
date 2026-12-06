import React, { useEffect } from 'react';
import Animated, {
  useAnimatedProps,
  useSharedValue,
  withRepeat,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import Svg, { Circle, Ellipse, G, Path } from 'react-native-svg';
import { colors } from '@/theme';

const O = colors.outline;
const SW = 3.6;
const AG = Animated.createAnimatedComponent(G);

function Legs({ phase }: { phase: 0 | 1 }) {
  // Two paddling frames: legs forward or back.
  const f = phase === 0 ? 0 : 1;
  const front = f ? 'M150 84 C156 96 166 102 174 104' : 'M150 84 C150 98 146 106 138 110';
  const back = f ? 'M58 84 C50 96 40 100 30 100' : 'M58 84 C62 98 70 104 78 108';
  const front2 = f ? 'M136 86 C134 98 126 106 118 108' : 'M136 86 C142 98 152 104 162 106';
  const back2 = f ? 'M72 86 C78 98 88 102 96 104' : 'M72 86 C66 98 56 102 46 102';
  return (
    <>
      {[front2, back2, front, back].map((d, i) => (
        <G key={i} opacity={i < 2 ? 0.9 : 1}>
          <Path d={d} stroke={O} strokeWidth={SW + 13} strokeLinecap="round" fill="none" />
          <Path d={d} stroke={i < 2 ? colors.furShade : colors.fur} strokeWidth={13} strokeLinecap="round" fill="none" />
        </G>
      ))}
    </>
  );
}

/**
 * Brownie swimming to the right, seen from the side, legs paddling.
 * Flip it with a scaleX transform on the parent to swim left.
 */
export function CapySwim({ size = 160, paddling = true }: { size?: number; paddling?: boolean }) {
  const t = useSharedValue(0);
  useEffect(() => {
    if (paddling) t.value = withRepeat(withTiming(1, { duration: 520, easing: Easing.linear }), -1, false);
  }, [paddling, t]);
  const a = useAnimatedProps(() => ({ opacity: t.value < 0.5 ? 1 : 0 }));
  const b = useAnimatedProps(() => ({ opacity: t.value < 0.5 ? 0 : 1 }));

  return (
    <Svg width={size} height={size * (124 / 220)} viewBox="0 0 220 124">
      <AG animatedProps={a}>
        <Legs phase={0} />
      </AG>
      <AG animatedProps={b}>
        <Legs phase={1} />
      </AG>
      {/* Body stretched out flat */}
      <Path
        d="M22 66 C20 42 52 30 100 30 C130 30 150 34 160 40 L170 92 C150 98 120 100 90 98 C48 96 24 88 22 66 Z"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
        strokeLinejoin="round"
      />
      <Path d="M40 80 C70 92 120 94 158 88" stroke={colors.furLight} strokeWidth={10} strokeLinecap="round" fill="none" />
      {/* Head */}
      <Circle cx={160} cy={22} r={9} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Path
        d="M136 50 C134 26 150 16 170 16 C192 16 206 28 208 48 C210 70 198 84 176 86 C152 88 138 72 136 50 Z"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
      />
      <Path
        d="M180 46 C190 40 204 42 208 52 C212 64 204 78 190 80 C180 80 174 72 174 62 C174 54 176 50 180 46 Z"
        fill={colors.snout}
      />
      <Ellipse cx={201} cy={52} rx={3} ry={2.4} fill={O} />
      <Path d="M158 46 Q165 40 172 46" stroke={O} strokeWidth={3.2} strokeLinecap="round" fill="none" />
      <Ellipse cx={164} cy={60} rx={6} ry={3.6} fill={colors.blush} opacity={0.85} />
      <Path d="M192 70 C196 74 202 72 204 68" stroke={O} strokeWidth={2.6} strokeLinecap="round" fill="none" />
    </Svg>
  );
}
