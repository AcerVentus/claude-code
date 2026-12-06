import React, { useEffect } from 'react';
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedProps,
  useFrameCallback,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { ClipPath, Defs, G, Path, Rect } from 'react-native-svg';
import { SILHOUETTE_H, SILHOUETTE_PATH, SILHOUETTE_W } from '@/components/art/silhouette';
import type { Layer } from '@/lib/stats';
import { colors } from '@/theme';

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedPath = Animated.createAnimatedComponent(Path);

// The silhouette's vertical extent inside its view box.
const TOP = 18;
const BOTTOM = 237;
const SPAN = BOTTOM - TOP;

function Band({ layer, level }: { layer: Layer; level: SharedValue<number> }) {
  const props = useAnimatedProps(() => {
    const lv = Math.min(1, level.value);
    const end = Math.min(layer.end, lv);
    const h = Math.max(0, end - layer.start) * SPAN;
    return { y: BOTTOM - end * SPAN, height: h + 0.6 };
  });
  return <AnimatedRect animatedProps={props} x={0} width={SILHOUETTE_W} fill={layer.color} />;
}

/**
 * Brownie's silhouette, filled from the bottom with today's drinks: one band
 * per drink in its own colour, with a gently moving surface on top.
 */
export function CapyFill({ layers, height }: { layers: Layer[]; height: number }) {
  const width = (height * SILHOUETTE_W) / SILHOUETTE_H;
  const total = layers.length ? layers[layers.length - 1].end : 0;
  const level = useSharedValue(0);
  const phase = useSharedValue(0);

  useEffect(() => {
    level.value = withTiming(total, { duration: 1100, easing: Easing.out(Easing.cubic) });
  }, [total, level]);

  useFrameCallback((f) => {
    'worklet';
    phase.value = (f.timeSinceFirstFrame / 1000) * 2.4;
  });

  // Colour of the band currently at the surface.
  const topColor = layers.length ? layers[layers.length - 1].color : colors.teal;

  const wave = useAnimatedProps(() => {
    const lv = Math.min(1, level.value);
    if (lv <= 0.002) return { d: 'M0 0' };
    const y = BOTTOM - lv * SPAN;
    let d = `M-4 ${y + 8}`;
    for (let x = -4; x <= SILHOUETTE_W + 4; x += 8) {
      d += `L${x} ${(y + Math.sin(x * 0.07 + phase.value) * 3 + Math.sin(x * 0.03 - phase.value * 0.6) * 1.5).toFixed(2)}`;
    }
    return { d: d + `L${SILHOUETTE_W + 4} ${y + 8}Z` };
  });

  return (
    <Svg width={width} height={height} viewBox={`0 0 ${SILHOUETTE_W} ${SILHOUETTE_H}`}>
      <Defs>
        <ClipPath id="capyFillClip">
          <Path d={SILHOUETTE_PATH} />
        </ClipPath>
      </Defs>
      <Path d={SILHOUETTE_PATH} fill={colors.silhouette} />
      <G clipPath="url(#capyFillClip)">
        {layers.map((l, i) => (
          <Band key={`${i}-${l.color}`} layer={l} level={level} />
        ))}
        <AnimatedPath animatedProps={wave} fill={topColor} />
      </G>
    </Svg>
  );
}
