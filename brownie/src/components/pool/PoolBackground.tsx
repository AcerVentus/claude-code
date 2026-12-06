import React, { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { fonts } from '@/theme';

/** Grout lines with a gentle wobble, as if seen through moving water. */
function tilePath(w: number, h: number, tile: number): string {
  let d = '';
  const step = 14;
  for (let x = tile / 2; x < w + tile; x += tile) {
    for (let y = -step; y <= h + step; y += step) {
      const wx = x + Math.sin(y * 0.045 + x * 0.3) * 2.2 + Math.sin(y * 0.11 + x) * 0.8;
      d += (y === -step ? 'M' : 'L') + wx.toFixed(1) + ' ' + y.toFixed(1);
    }
  }
  for (let y = tile / 2; y < h + tile; y += tile) {
    for (let x = -step; x <= w + step; x += step) {
      const wy = y + Math.sin(x * 0.05 + y * 0.27) * 2.2 + Math.sin(x * 0.13 + y) * 0.8;
      d += (x === -step ? 'M' : 'L') + x.toFixed(1) + ' ' + wy.toFixed(1);
    }
  }
  return d;
}

/** Soft wavy bands of sunlight, wider than the screen so they can drift. */
function lightPath(w: number, h: number, seed: number): string {
  let d = '';
  const gap = 90;
  for (let row = -2; row < h / gap + 3; row++) {
    const y0 = row * gap + seed * 37;
    for (let x = -w * 0.25; x <= w * 1.25; x += 18) {
      const y = y0 + Math.sin(x * 0.018 + row * 1.7 + seed) * 16 + Math.sin(x * 0.047 + row) * 6;
      d += (x === -w * 0.25 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
  }
  return d;
}

function LightLayer({
  width,
  height,
  seed,
  duration,
  dx,
  dy,
  opacity,
  strokeWidth,
}: {
  width: number;
  height: number;
  seed: number;
  duration: number;
  dx: number;
  dy: number;
  opacity: number;
  strokeWidth: number;
}) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [duration, t]);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: (t.value - 0.5) * dx }, { translateY: (t.value - 0.5) * dy }],
  }));
  const d = useMemo(() => lightPath(width, height, seed), [width, height, seed]);
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      <Svg width={width} height={height}>
        <Path d={d} stroke="#FFFFFF" strokeOpacity={opacity * 0.5} strokeWidth={strokeWidth * 2.4} fill="none" strokeLinecap="round" />
        <Path d={d} stroke="#FFFFFF" strokeOpacity={opacity} strokeWidth={strokeWidth} fill="none" strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/**
 * The pool, seen from directly above: water that deepens toward the bottom,
 * the app name painted on the floor, wobbly tiles over it, and drifting light.
 * `children` render between the floor and the light (the float's shadow).
 */
export function PoolBackground({
  width,
  height,
  name,
  children,
}: {
  width: number;
  height: number;
  name: string;
  children?: React.ReactNode;
}) {
  const tile = Math.round(width / 6.2);
  const tiles = useMemo(() => tilePath(width, height, tile), [width, height, tile]);
  const fontSize = Math.round(width * 0.21);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="water" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#4DB8F0" />
            <Stop offset="1" stopColor="#2A8BDA" />
          </LinearGradient>
          <LinearGradient id="edgeL" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#0F5BA8" stopOpacity="0.28" />
            <Stop offset="1" stopColor="#0F5BA8" stopOpacity="0" />
          </LinearGradient>
          <LinearGradient id="edgeR" x1="1" y1="0" x2="0" y2="0">
            <Stop offset="0" stopColor="#0F5BA8" stopOpacity="0.28" />
            <Stop offset="1" stopColor="#0F5BA8" stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={width} height={height} fill="url(#water)" />
        <SvgText
          x={width / 2}
          y={height * 0.5 + fontSize * 0.34}
          fontSize={fontSize}
          fontFamily={fonts.black}
          fontWeight="900"
          fill="#0B3C7A"
          fillOpacity={0.2}
          textAnchor="middle"
        >
          {name}
        </SvgText>
        {/* Grout shadow, then grout */}
        <Path d={tiles} stroke="#0B4E92" strokeOpacity={0.12} strokeWidth={3} fill="none" transform="translate(1.5 1.5)" />
        <Path d={tiles} stroke="#FFFFFF" strokeOpacity={0.55} strokeWidth={2.2} fill="none" />
        <Rect x={0} y={0} width={18} height={height} fill="url(#edgeL)" />
        <Rect x={width - 18} y={0} width={18} height={height} fill="url(#edgeR)" />
      </Svg>
      {children}
      <LightLayer width={width} height={height} seed={0} duration={9000} dx={70} dy={40} opacity={0.12} strokeWidth={5} />
      <LightLayer width={width} height={height} seed={1.3} duration={13000} dx={-90} dy={30} opacity={0.08} strokeWidth={9} />
    </View>
  );
}
