import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn, ZoomOut } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { colors } from '@/theme';
import { PillButton, tap } from './PillButton';
import { Txt } from './Txt';

/** Hold to repeat, tap to step once. */
function StepButton({ sign, onStep }: { sign: 1 | -1; onStep: () => void }) {
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sign > 0 ? 'Increase' : 'Decrease'}
      onPress={() => {
        tap();
        onStep();
      }}
      onLongPress={() => {
        stop();
        timer.current = setInterval(onStep, 70);
      }}
      onPressOut={stop}
      style={styles.step}
    >
      <Svg width={18} height={18} viewBox="0 0 18 18">
        <Path d={sign > 0 ? 'M3 9 H15 M9 3 V15' : 'M3 9 H15'} stroke={colors.ink} strokeWidth={2.6} strokeLinecap="round" />
      </Svg>
    </Pressable>
  );
}

/** A small centred card to pick a number with − and + buttons. */
export function StepperSheet({
  title,
  value,
  min,
  max,
  step,
  format,
  accent = colors.teal,
  onDone,
  onCancel,
}: {
  title: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  accent?: string;
  onDone: (v: number) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(value);
  const bump = (d: number) => setV((cur) => Math.min(max, Math.max(min, Math.round((cur + d) / step) * step)));
  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View entering={FadeIn} exiting={FadeOut} style={[StyleSheet.absoluteFill, styles.scrim]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel="Cancel" />
      </Animated.View>
      <View style={styles.center} pointerEvents="box-none">
        <Animated.View entering={ZoomIn.springify().damping(16)} exiting={ZoomOut.duration(150)} style={styles.card}>
          <Txt weight="extrabold" size={15} color={colors.inkSoft} align="center">
            {title}
          </Txt>
          <View style={styles.row}>
            <StepButton sign={-1} onStep={() => bump(-step)} />
            <Txt weight="black" size={40} align="center" style={{ minWidth: 150 }}>
              {format(v)}
            </Txt>
            <StepButton sign={1} onStep={() => bump(step)} />
          </View>
          <PillButton label="Done" background={accent} height={50} onPress={() => onDone(v)} />
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { backgroundColor: 'rgba(10,30,40,0.4)' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: {
    width: 320,
    backgroundColor: colors.white,
    borderRadius: 28,
    padding: 22,
    gap: 18,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 10,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  step: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
