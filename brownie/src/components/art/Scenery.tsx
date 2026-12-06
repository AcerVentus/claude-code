import React from 'react';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

/** Rounded bush clumps along the bottom of a scene. */
export function Bushes({ width, height }: { width: number; height: number }) {
  const back = bushPath(width, height, height * 0.42, 9, 1.1);
  const front = bushPath(width, height, height * 0.62, 7, 0.2);
  return (
    <Svg width={width} height={height}>
      <Path d={back} fill="#5DBB4C" />
      <Path d={front} fill="#3FA548" />
      <Circle cx={width * 0.18} cy={height * 0.62} r={3} fill="#9BE07F" />
      <Circle cx={width * 0.72} cy={height * 0.58} r={3} fill="#9BE07F" />
      <Circle cx={width * 0.46} cy={height * 0.8} r={2.5} fill="#9BE07F" />
    </Svg>
  );
}

function bushPath(w: number, h: number, top: number, bumps: number, seed: number): string {
  const step = w / bumps;
  let d = `M0 ${h} L0 ${top + 10}`;
  for (let i = 0; i < bumps; i++) {
    const x0 = i * step;
    const x1 = x0 + step;
    const rise = top - (Math.sin(i * 2.3 + seed) * 0.5 + 0.5) * h * 0.22;
    d += ` C${x0 + step * 0.05} ${rise} ${x1 - step * 0.05} ${rise} ${x1} ${top + 10}`;
  }
  return d + ` L${w} ${h} Z`;
}

/** A soft city skyline far away, for the reminder card. */
export function Skyline({ width, height }: { width: number; height: number }) {
  const blocks: [number, number, number][] = [
    [0.02, 0.5, 0.1],
    [0.12, 0.35, 0.08],
    [0.2, 0.6, 0.12],
    [0.33, 0.42, 0.07],
    [0.41, 0.25, 0.1],
    [0.52, 0.55, 0.09],
    [0.62, 0.38, 0.11],
    [0.74, 0.5, 0.08],
    [0.83, 0.3, 0.1],
    [0.93, 0.55, 0.07],
  ];
  return (
    <Svg width={width} height={height}>
      {blocks.map(([x, top, w], i) => (
        <Rect key={i} x={x * width} y={top * height} width={w * width} height={height} rx={3} fill="#BFE3F5" />
      ))}
    </Svg>
  );
}

/** Sky for the reminder card, with two diagonal rays of light. */
export function Sky({ width, height }: { width: number; height: number }) {
  return (
    <Svg width={width} height={height}>
      <Defs>
        <LinearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#9AD8F4" />
          <Stop offset="1" stopColor="#E3F5FD" />
        </LinearGradient>
      </Defs>
      <Rect width={width} height={height} fill="url(#sky)" />
      <Path d={`M${width * 0.62} 0 L${width * 0.78} 0 L${width * 0.34} ${height} L${width * 0.2} ${height} Z`} fill="#FFFFFF" opacity={0.18} />
      <Path d={`M${width * 0.84} 0 L${width * 0.9} 0 L${width * 0.5} ${height} L${width * 0.44} ${height} Z`} fill="#FFFFFF" opacity={0.14} />
    </Svg>
  );
}

/** A translucent ice cube, seen at an angle. */
export function IceCube({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Path d="M18 30 L56 14 L88 34 L50 52 Z" fill="#FFFFFF" opacity={0.5} />
      <Path d="M18 30 L50 52 L48 92 L16 72 Z" fill="#FFFFFF" opacity={0.32} />
      <Path d="M50 52 L88 34 L86 74 L48 92 Z" fill="#FFFFFF" opacity={0.2} />
      <Path d="M28 32 L52 22" stroke="#FFFFFF" strokeWidth={5} strokeLinecap="round" opacity={0.7} />
    </Svg>
  );
}

/** Tiny rounded-square app icon with Brownie's face. */
export function AppBadge({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40">
      <Rect width={40} height={40} rx={10} fill="#F7A84F" />
      <Circle cx={11} cy={11} r={4} fill="#E89E5B" stroke="#4A2614" strokeWidth={1.6} />
      <Circle cx={29} cy={11} r={4} fill="#E89E5B" stroke="#4A2614" strokeWidth={1.6} />
      <Path d="M6 22 C6 12 12 8 20 8 C28 8 34 12 34 22 C34 31 28 35 20 35 C12 35 6 31 6 22 Z" fill="#E89E5B" stroke="#4A2614" strokeWidth={1.8} />
      <Path d="M13 19 Q15.5 16.5 18 19 M22 19 Q24.5 16.5 27 19" stroke="#4A2614" strokeWidth={1.6} strokeLinecap="round" fill="none" />
      <Path d="M13 27 C13 23 16 22 20 22 C24 22 27 23 27 27 C27 31 24 33 20 33 C16 33 13 31 13 27 Z" fill="#B87447" />
      <Circle cx={17.5} cy={26} r={1.1} fill="#4A2614" />
      <Circle cx={22.5} cy={26} r={1.1} fill="#4A2614" />
    </Svg>
  );
}
