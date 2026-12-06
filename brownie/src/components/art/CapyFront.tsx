import React from 'react';
import Svg, { Circle, Ellipse, G, Path } from 'react-native-svg';
import { colors } from '@/theme';

const O = colors.outline;
const SW = 3.6;

export type FrontPose = 'sit' | 'sip' | 'leap';

function Head({ y = 0 }: { y?: number }) {
  return (
    <G transform={`translate(0 ${y})`}>
      <Circle cx={64} cy={42} r={9} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Circle cx={64} cy={42} r={4} fill={colors.blush} />
      <Circle cx={136} cy={42} r={9} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Circle cx={136} cy={42} r={4} fill={colors.blush} />
      <Path
        d="M50 82 C48 48 70 30 100 30 C130 30 152 48 150 82 C149 108 128 122 100 122 C72 122 51 108 50 82 Z"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
      />
      <Path d="M76 74 Q84 66 92 74" stroke={O} strokeWidth={3.4} strokeLinecap="round" fill="none" />
      <Path d="M108 74 Q116 66 124 74" stroke={O} strokeWidth={3.4} strokeLinecap="round" fill="none" />
      <Ellipse cx={68} cy={90} rx={7} ry={4.2} fill={colors.blush} opacity={0.85} />
      <Ellipse cx={132} cy={90} rx={7} ry={4.2} fill={colors.blush} opacity={0.85} />
      <Path
        d="M70 98 C70 84 84 79 100 79 C116 79 130 84 130 98 C130 112 116 119 100 119 C84 119 70 112 70 98 Z"
        fill={colors.snout}
      />
      <Ellipse cx={91} cy={91} rx={3.6} ry={2.8} fill={O} />
      <Ellipse cx={109} cy={91} rx={3.6} ry={2.8} fill={O} />
      <Path
        d="M100 96 V102 M90 102 C94 108 100 106 100 102 C100 106 106 108 110 102"
        stroke={O}
        strokeWidth={2.8}
        strokeLinecap="round"
        fill="none"
      />
    </G>
  );
}

function Body() {
  return (
    <>
      <Path
        d="M44 196 C36 150 56 112 100 112 C144 112 164 150 156 196 C152 214 132 220 100 220 C68 220 48 214 44 196 Z"
        fill={colors.fur}
        stroke={O}
        strokeWidth={SW}
      />
      <Ellipse cx={100} cy={176} rx={34} ry={34} fill={colors.furLight} />
    </>
  );
}

function SitFeet() {
  return (
    <>
      <Ellipse cx={72} cy={214} rx={18} ry={11} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Ellipse cx={128} cy={214} rx={18} ry={11} fill={colors.fur} stroke={O} strokeWidth={SW} />
      <Path d="M66 220 v-4 M72 221 v-4 M78 220 v-4 M122 220 v-4 M128 221 v-4 M134 220 v-4" stroke={O} strokeWidth={2.2} strokeLinecap="round" />
    </>
  );
}

/** Brownie facing you: sitting, sipping from a glass, or mid-leap. */
export function CapyFront({ size = 160, pose = 'sit' }: { size?: number; pose?: FrontPose }) {
  const h = size * (230 / 200);
  if (pose === 'leap') {
    return (
      <Svg width={size} height={h} viewBox="0 0 200 230">
        {/* Legs kicked out */}
        <Path d="M66 184 C54 194 44 204 38 214" stroke={O} strokeWidth={SW + 19} strokeLinecap="round" fill="none" />
        <Path d="M66 184 C54 194 44 204 38 214" stroke={colors.fur} strokeWidth={19} strokeLinecap="round" fill="none" />
        <Path d="M134 184 C146 194 156 204 162 214" stroke={O} strokeWidth={SW + 19} strokeLinecap="round" fill="none" />
        <Path d="M134 184 C146 194 156 204 162 214" stroke={colors.fur} strokeWidth={19} strokeLinecap="round" fill="none" />
        {/* Arms thrown up */}
        <Path d="M60 138 C42 128 28 112 20 92" stroke={O} strokeWidth={SW + 17} strokeLinecap="round" fill="none" />
        <Path d="M60 138 C42 128 28 112 20 92" stroke={colors.fur} strokeWidth={17} strokeLinecap="round" fill="none" />
        <Path d="M140 138 C158 128 172 112 180 92" stroke={O} strokeWidth={SW + 17} strokeLinecap="round" fill="none" />
        <Path d="M140 138 C158 128 172 112 180 92" stroke={colors.fur} strokeWidth={17} strokeLinecap="round" fill="none" />
        <Path
          d="M50 180 C44 140 62 112 100 112 C138 112 156 140 150 180 C146 202 128 210 100 210 C72 210 54 202 50 180 Z"
          fill={colors.fur}
          stroke={O}
          strokeWidth={SW}
        />
        <Ellipse cx={100} cy={168} rx={30} ry={30} fill={colors.furLight} />
        <Head />
        {/* Open, happy mouth */}
        <Path d="M92 104 C94 112 106 112 108 104 Z" fill="#8E3B2C" />
      </Svg>
    );
  }

  return (
    <Svg width={size} height={h} viewBox="0 0 200 230">
      <Body />
      <SitFeet />
      {pose === 'sip' ? (
        <G>
          {/* Glass with a straw up to the mouth */}
          <Path d="M110 128 L103 100" stroke="#EE5A5A" strokeWidth={4.5} strokeLinecap="round" />
          <Path d="M84 124 H120 L116 166 C116 170 113 172 110 172 H94 C91 172 88 170 88 166 Z" fill="#E9F6FB" stroke={O} strokeWidth={SW} strokeLinejoin="round" />
          <Path d="M87 138 H117 L115 165 C115 168 113 170 110 170 H94 C91 170 89 168 89 165 Z" fill="#7FD3F2" />
          <Circle cx={96} cy={150} r={2.2} fill="#FFFFFF" />
          <Circle cx={108} cy={158} r={1.6} fill="#FFFFFF" />
          {/* Paws on the glass */}
          <Ellipse cx={82} cy={150} rx={10} ry={13} fill={colors.fur} stroke={O} strokeWidth={SW} />
          <Ellipse cx={122} cy={150} rx={10} ry={13} fill={colors.fur} stroke={O} strokeWidth={SW} />
        </G>
      ) : (
        <G>
          <Ellipse cx={74} cy={160} rx={11} ry={15} fill={colors.fur} stroke={O} strokeWidth={SW} transform="rotate(20 74 160)" />
          <Ellipse cx={126} cy={160} rx={11} ry={15} fill={colors.fur} stroke={O} strokeWidth={SW} transform="rotate(-20 126 160)" />
        </G>
      )}
      <Head />
    </Svg>
  );
}
