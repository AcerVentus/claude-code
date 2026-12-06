import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

type P = { size?: number; color?: string };

export function SexIcon({ size = 20, color = '#fff' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round">
      <Circle cx={10} cy={14} r={5.5} />
      <Path d="M14 10 L20 4 M15 4 H20 V9" />
    </Svg>
  );
}

export function WeightIcon({ size = 20, color = '#fff' }: P) {
  // A kettlebell: round, solid body under a looped handle.
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M7.6 11 C5.6 6 7.4 3 12 3 C16.6 3 18.4 6 16.4 11" />
      <Path d="M5 15.2 A7 7 0 0 1 19 15.2 C19 18 17.6 20 16.2 21 H7.8 C6.4 20 5 18 5 15.2 Z" fill={color} />
    </Svg>
  );
}

export function ActivityIcon({ size = 20, color = '#fff' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M3 17 C7 17 8 13 11 13 C13 13 14 16 17 16 L21 16 L21 19 L3 19 Z" />
      <Path d="M9 13 L8 8 L12 6" />
    </Svg>
  );
}

export function TempIcon({ size = 20, color = '#fff' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round">
      <Path d="M10 4 A2 2 0 0 1 14 4 V13.5 A4.5 4.5 0 1 1 10 13.5 Z" />
      <Path d="M12 9 V16" />
    </Svg>
  );
}

export function InfoIcon({ size = 14, color = '#fff' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round">
      <Circle cx={8} cy={8} r={6.5} />
      <Path d="M8 7.2 V11.2 M8 4.8 V5" />
    </Svg>
  );
}

export function MenuIcon({ size = 18, color = '#1D2433' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round">
      <Path d="M3 6 H17 M3 10 H17 M3 14 H17" />
    </Svg>
  );
}

export function ChevronIcon({ size = 14, color = '#A3A9B5' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M6 3 L11 8 L6 13" />
    </Svg>
  );
}

export function TrophyIcon({ size = 16, color = '#D4932C' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M7 3 H17 V9 A5 5 0 0 1 7 9 Z" fill={color} />
      <Path d="M7 5 H3 C3 9 5 10 7 10 M17 5 H21 C21 9 19 10 17 10" stroke={color} strokeWidth={2} fill="none" />
      <Rect x={10.5} y={13} width={3} height={4} fill={color} />
      <Rect x={7} y={17} width={10} height={3.5} rx={1.5} fill={color} />
    </Svg>
  );
}

export function DropIcon({ size = 14, color = '#1FC1D9' }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16">
      <Path d="M8 1.5 C10.5 5 13 7.5 13 10.2 A5 5 0 0 1 3 10.2 C3 7.5 5.5 5 8 1.5 Z" fill={color} />
      <Path d="M6 10.5 A2.2 2.2 0 0 0 8 12.6" stroke="#fff" strokeWidth={1.3} strokeLinecap="round" fill="none" />
    </Svg>
  );
}
