import React from 'react';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { colors } from '@/theme';

const O = colors.outline;
const SW = 3.6;

/** Frosting ring with a drippy outer edge, as one even-odd path. */
function frostingPath(): string {
  const cx = 100;
  const cy = 100;
  let d = '';
  const n = 64;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 80 + 4.5 * Math.sin(a * 9) + 2 * Math.sin(a * 23 + 1);
    d += (i === 0 ? 'M' : 'L') + (cx + Math.cos(a) * r).toFixed(1) + ' ' + (cy + Math.sin(a) * r).toFixed(1);
  }
  d += 'Z';
  const ri = 38;
  d += `M${cx + ri} ${cy}A${ri} ${ri} 0 1 0 ${cx - ri} ${cy}A${ri} ${ri} 0 1 0 ${cx + ri} ${cy}Z`;
  return d;
}

const FROSTING = frostingPath();

const SPRINKLES: { x: number; y: number; r: number; c: string }[] = [
  { x: 40, y: 70, r: -30, c: '#FFFFFF' },
  { x: 30, y: 105, r: 70, c: '#FFD34E' },
  { x: 42, y: 140, r: 20, c: '#5BC0EB' },
  { x: 160, y: 66, r: 40, c: '#5BC0EB' },
  { x: 171, y: 102, r: -60, c: '#FFFFFF' },
  { x: 160, y: 140, r: -20, c: '#FFD34E' },
  { x: 62, y: 38, r: 10, c: '#7BD389' },
  { x: 138, y: 36, r: -15, c: '#FFFFFF' },
  { x: 58, y: 168, r: 50, c: '#7BD389' },
  { x: 142, y: 168, r: -45, c: '#FFFFFF' },
  { x: 100, y: 182, r: 85, c: '#5BC0EB' },
];

/**
 * Brownie lying on a donut float, seen from directly above. The float is
 * centred in the 200×200 view box, so rotating the view rotates around the
 * float's centre.
 */
export function CapyFloat({ size = 180 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 200 200">
      {/* Donut */}
      <Circle cx={100} cy={100} r={88} fill={colors.dough} stroke={O} strokeWidth={SW} />
      <Path d={FROSTING} fill={colors.donut} fillRule="evenodd" />
      <Path
        d="M38 64 A72 72 0 0 1 84 30"
        stroke="#FFFFFF"
        strokeOpacity={0.55}
        strokeWidth={6}
        strokeLinecap="round"
        fill="none"
      />
      {SPRINKLES.map((s, i) => (
        <Rect
          key={i}
          x={s.x - 6}
          y={s.y - 2}
          width={12}
          height={4.4}
          rx={2.2}
          fill={s.c}
          transform={`rotate(${s.r} ${s.x} ${s.y})`}
        />
      ))}
      <Circle cx={100} cy={100} r={38} fill={colors.donutShade} stroke={O} strokeWidth={SW} />

      {/* Feet over the bottom of the ring */}
      <G>
        <Ellipse cx={76} cy={162} rx={14} ry={11} fill={colors.fur} stroke={O} strokeWidth={SW} />
        <Ellipse cx={124} cy={162} rx={14} ry={11} fill={colors.fur} stroke={O} strokeWidth={SW} />
        <Path d="M71 168 v-4 M77 169 v-4 M83 168 v-4" stroke={O} strokeWidth={2.2} strokeLinecap="round" />
        <Path d="M117 168 v-4 M123 169 v-4 M129 168 v-4" stroke={O} strokeWidth={2.2} strokeLinecap="round" />
      </G>

      {/* Body */}
      <Path
        d="M52 112 C50 78 70 64 100 64 C130 64 150 78 148 112 C146 146 128 160 100 160 C72 160 54 146 52 112 Z"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
      />
      <Ellipse cx={100} cy={122} rx={30} ry={30} fill={colors.furLight} />

      {/* Left arm tucked behind the head, relaxing */}
      <Path
        d="M60 96 C44 80 44 56 58 44 C64 40 72 42 72 50 C70 62 68 76 74 90"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
        strokeLinejoin="round"
      />

      {/* Head */}
      <Path
        d="M62 58 C60 32 76 20 100 20 C124 20 140 32 138 58 C137 80 122 90 100 90 C78 90 63 80 62 58 Z"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
      />
      {/* Ears */}
      <Circle cx={68} cy={26} r={10} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Circle cx={68} cy={26} r={4.5} fill={colors.blush} />
      <Circle cx={132} cy={26} r={10} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Circle cx={132} cy={26} r={4.5} fill={colors.blush} />
      {/* Cover the ear joins so the head reads as one shape */}
      <Path d="M70 36 C80 26 120 26 130 36 L130 44 L70 44 Z" fill={colors.fur} />

      {/* Snout */}
      <Path
        d="M78 68 C78 58 88 54 100 54 C112 54 122 58 122 68 C122 80 112 86 100 86 C88 86 78 80 78 68 Z"
        fill={colors.snout}
      />
      <Ellipse cx={92} cy={64} rx={3.4} ry={2.6} fill={O} />
      <Ellipse cx={108} cy={64} rx={3.4} ry={2.6} fill={O} />
      <Path
        d="M100 68 V74 M90 74 C94 80 100 78 100 74 C100 78 106 80 110 74"
        stroke={O}
        strokeWidth={2.6}
        strokeLinecap="round"
        fill="none"
      />
      {/* Blush */}
      <Ellipse cx={70} cy={60} rx={5} ry={3} fill={colors.blush} opacity={0.8} />
      <Ellipse cx={130} cy={60} rx={5} ry={3} fill={colors.blush} opacity={0.8} />

      {/* Sunglasses */}
      <G>
        <Path d="M90 42 H110" stroke={colors.black} strokeWidth={4} strokeLinecap="round" />
        <Rect x={66} y={34} width={28} height={18} rx={8} fill={colors.black} />
        <Rect x={106} y={34} width={28} height={18} rx={8} fill={colors.black} />
        <Path d="M72 40 L80 38" stroke="#FFFFFF" strokeWidth={3} strokeLinecap="round" opacity={0.85} />
        <Path d="M112 40 L120 38" stroke="#FFFFFF" strokeWidth={3} strokeLinecap="round" opacity={0.85} />
      </G>

      {/* Drink with an orange slice, held on the belly */}
      <G>
        <Circle cx={124} cy={118} r={16} fill="#FFFFFF" stroke={O} strokeWidth={SW} />
        <Circle cx={124} cy={118} r={11.5} fill="#FFB547" />
        <Circle cx={119} cy={114} r={8} fill="#FF9F1C" stroke="#FFF4E0" strokeWidth={1.6} />
        <Path
          d="M119 106 V122 M111 114 H127 M113.4 108.4 L124.6 119.6 M113.4 119.6 L124.6 108.4"
          stroke="#FFF4E0"
          strokeWidth={1.2}
        />
        <Path d="M128 114 L138 100" stroke="#3FB6E8" strokeWidth={4} strokeLinecap="round" />
      </G>
      {/* Right paw holding the cup */}
      <Ellipse
        cx={141}
        cy={121}
        rx={8.5}
        ry={11}
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
        transform="rotate(-18 141 121)"
      />
    </Svg>
  );
}
