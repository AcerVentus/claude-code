import React from 'react';
import Svg, { Circle, ClipPath, Defs, G, Path, Rect } from 'react-native-svg';
import type { VesselKind } from '@/lib/drinks';

export const EMPTY = '#ECEEF2';

/**
 * Shapes for every kind of drink container, in a 120×160 view box.
 * `inner` is the space the drink fills; `top` and `bottom` are the y range
 * a full and an empty drink reach.
 */
export type VesselGeometry = {
  inner: string;
  top: number;
  bottom: number;
  /** Drawn behind the drink (handle, lid, stem…). */
  back?: (color: string) => React.ReactNode;
  /** Drawn over the drink (straw, rim, lid…). */
  front?: (color: string) => React.ReactNode;
};

const glassInner = 'M10 8 H110 L101 140 C100.4 148 95 152 88 152 H32 C25 152 19.6 148 19 140 Z';

export const VESSELS: Record<VesselKind, VesselGeometry> = {
  glass: { inner: glassInner, top: 8, bottom: 152 },
  straw: {
    inner: glassInner,
    top: 22,
    bottom: 152,
    front: () => (
      <Path d="M70 118 L96 -6" stroke="#F4D7A6" strokeWidth={8} strokeLinecap="round" />
    ),
  },
  mug: {
    inner: 'M8 26 H94 V132 C94 144 86 152 74 152 H28 C16 152 8 144 8 132 Z',
    top: 34,
    bottom: 152,
    back: (c) => (
      <Path d="M92 56 C120 52 122 112 92 110" stroke={c} strokeWidth={13} strokeLinecap="round" fill="none" />
    ),
  },
  cup: {
    inner: 'M18 40 H102 L94 144 C93.4 149 90 152 85 152 H35 C30 152 26.6 149 26 144 Z',
    top: 40,
    bottom: 152,
    front: () => (
      <G>
        <Path d="M10 30 C10 24 14 20 20 20 H100 C106 20 110 24 110 30 V40 H10 Z" fill="#FFFFFF" />
        <Path d="M34 20 C36 10 44 6 60 6 C76 6 84 10 86 20 Z" fill="#FFFFFF" />
        <Rect x={22} y={78} width={76} height={34} fill="#FFFFFF" opacity={0.95} />
        <Circle cx={60} cy={95} r={10} fill="none" stroke="#D2B48C" strokeWidth={3} />
      </G>
    ),
  },
  can: {
    inner: 'M24 22 H96 V140 C96 147 91 152 84 152 H36 C29 152 24 147 24 140 Z',
    top: 22,
    bottom: 152,
    front: () => (
      <G>
        <Path d="M24 22 C24 14 30 10 38 10 H82 C90 10 96 14 96 22 Z" fill="#D9DCE2" />
        <Circle cx={60} cy={86} r={18} fill="#FFFFFF" opacity={0.9} />
      </G>
    ),
  },
  stem: {
    inner: 'M18 8 H102 C102 60 86 92 60 92 C34 92 18 60 18 8 Z',
    top: 18,
    bottom: 92,
    back: () => (
      <G>
        <Rect x={56} y={90} width={8} height={52} fill={EMPTY} />
        <Path d="M30 152 C30 144 44 140 60 140 C76 140 90 144 90 152 Z" fill={EMPTY} />
      </G>
    ),
  },
};

let clipSeq = 0;

/** A static drink container filled to `level` (0–1). Used for icons. */
export function Vessel({
  kind,
  color,
  level = 0.62,
  size = 40,
}: {
  kind: VesselKind;
  color: string;
  level?: number;
  size?: number;
}) {
  const g = VESSELS[kind];
  const [id] = React.useState(() => `v${clipSeq++}`);
  const y = g.bottom - (g.bottom - g.top) * level;
  return (
    <Svg width={size} height={size * (160 / 120)} viewBox="-4 -8 128 168">
      <Defs>
        <ClipPath id={id}>
          <Path d={g.inner} />
        </ClipPath>
      </Defs>
      {g.back?.(color)}
      <Path d={g.inner} fill={EMPTY} />
      <G clipPath={`url(#${id})`}>
        <Rect x={0} y={y} width={120} height={160} fill={color} />
        <Circle cx={60} cy={(y + g.bottom) / 2 + 4} r={13} fill="none" stroke="#FFFFFF" strokeOpacity={0.85} strokeWidth={4} />
      </G>
      {g.front?.(color)}
    </Svg>
  );
}
