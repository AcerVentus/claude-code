import { router, useLocalSearchParams, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CapySwim } from '@/components/art/CapySwim';
import { IceCube } from '@/components/art/Scenery';
import { ActivityIcon, InfoIcon, SexIcon, TempIcon, WeightIcon } from '@/components/ui/Icons';
import { PillButton, tap } from '@/components/ui/PillButton';
import { StepperSheet } from '@/components/ui/StepperSheet';
import { Txt } from '@/components/ui/Txt';
import {
  ACTIVITY_LABEL,
  type Activity,
  CLIMATE_LABEL,
  type Climate,
  MAX_GOAL_ML,
  MIN_GOAL_ML,
  calculateGoal,
} from '@/lib/goal';
import { useStore } from '@/lib/store';
import { ML_PER_OZ, formatAmount, formatNumber } from '@/lib/units';
import { colors } from '@/theme';

const KG_PER_LB = 0.453592;

/** Brownie paddles across, turns around, and paddles back. */
function Swimmer({ width, top, size }: { width: number; top: number; size: number }) {
  const x = useSharedValue(-size);
  const dir = useSharedValue(1);
  const t = useSharedValue(0);
  const speed = width / 4.2; // px per second

  useFrameCallback((f) => {
    'worklet';
    const dt = Math.min(0.05, (f.timeSincePreviousFrame ?? 16) / 1000);
    t.value = f.timeSinceFirstFrame / 1000;
    x.value += dir.value * speed * dt;
    if (dir.value > 0 && x.value > width + size * 0.2) dir.value = -1;
    if (dir.value < 0 && x.value < -size * 1.2) dir.value = 1;
  });

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.value },
      { translateY: Math.sin(t.value * 3.2) * 4 },
      { rotate: `${Math.sin(t.value * 3.2 + 0.8) * 3}deg` },
      { scaleX: dir.value },
    ],
  }));

  return (
    <Animated.View pointerEvents="none" style={[styles.swimmer, { top }, style]}>
      <CapySwim size={size} />
    </Animated.View>
  );
}

function Cube({ x, y, size, delay, spin }: { x: number; y: number; size: number; delay: number; spin: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withRepeat(withTiming(1, { duration: 3200 + delay, easing: Easing.inOut(Easing.sin) }), -1, true));
  }, [delay, t]);
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: (t.value - 0.5) * 14 },
      { translateX: (t.value - 0.5) * 6 },
      { rotate: `${spin + (t.value - 0.5) * 16}deg` },
    ],
  }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: x, top: y }, style]}>
      <IceCube size={size} />
    </Animated.View>
  );
}

/** Counts smoothly from the old goal to the new one. */
function useTween(target: number) {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = Date.now();
    const a = from.current;
    let raf = 0;
    const step = () => {
      const k = Math.min(1, (Date.now() - start) / 450);
      const e = 1 - Math.pow(1 - k, 3);
      const v = a + (target - a) * e;
      setShown(v);
      from.current = v;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return shown;
}

function Row({ label, icon, onPress }: { label: string; icon: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => {
        tap();
        onPress();
      }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: 'rgba(255,255,255,0.32)' }]}
    >
      <Txt weight="extrabold" size={14} color={colors.white}>
        {label}
      </Txt>
      {icon}
    </Pressable>
  );
}

const nextActivity: Record<Activity, Activity> = { low: 'medium', medium: 'high', high: 'low' };
const nextClimate: Record<Climate, Climate> = { cool: 'mild', mild: 'hot', hot: 'cool' };

/** 04 · Your goal — swims through ice cubes. */
export default function Goal() {
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const segments = useSegments();
  const editing = edit === '1' || segments[segments.length - 1] === 'goal-edit';
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { state, update } = useStore();
  const { profile, units, goalMl, goalMode } = state;
  const [sheet, setSheet] = useState<null | 'weight' | 'custom'>(null);
  const shown = useTween(goalMl);

  const pop = useSharedValue(1);
  useEffect(() => {
    pop.value = withSequence(withTiming(1.06, { duration: 120 }), withTiming(1, { duration: 220 }));
  }, [goalMl, pop]);
  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));

  const setProfile = (patch: Partial<typeof profile>) => {
    const p = { ...profile, ...patch };
    update({ profile: p, goalMl: calculateGoal(p), goalMode: 'calculated' });
  };

  const finish = () => {
    if (editing) {
      router.back();
      return;
    }
    update({ onboarded: true });
    if (router.canDismiss()) router.dismissAll();
    router.replace('/home');
  };

  const metric = units === 'ml';
  const weightLabel = profile.weightKg
    ? metric
      ? `${Math.round(profile.weightKg)} kg`
      : `${Math.round(profile.weightKg / KG_PER_LB)} lb`
    : 'Weight';
  const caption = goalMode === 'common' ? 'Common goal' : goalMode === 'custom' ? 'Custom goal' : 'Your goal';

  const cubes = [
    { x: -width * 0.06, y: height * 0.3, size: 70, delay: 0, spin: -12 },
    { x: width * 0.82, y: height * 0.24, size: 62, delay: 400, spin: 18 },
    { x: width * 0.78, y: height * 0.62, size: 76, delay: 900, spin: -6 },
    { x: -width * 0.04, y: height * 0.74, size: 58, delay: 1300, spin: 24 },
    { x: width * 0.5, y: height * 0.88, size: 54, delay: 700, spin: 8 },
    { x: width * 0.6, y: height * 0.07, size: 40, delay: 1600, spin: -20 },
  ];

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <StatusBar style="light" />
      {cubes.map((c, i) => (
        <Cube key={i} {...c} />
      ))}
      <Swimmer width={width} top={insets.top + height * 0.06} size={Math.min(170, width * 0.42)} />

      <View style={styles.top}>
        <Pressable
          accessibilityRole="button"
          hitSlop={12}
          onPress={() => {
            tap();
            finish();
          }}
        >
          <Txt weight="extrabold" size={12} color="rgba(255,255,255,0.85)" style={{ letterSpacing: 1 }}>
            {editing ? 'DONE' : 'SKIP'}
          </Txt>
        </Pressable>
      </View>

      <View style={styles.body}>
        <Animated.View entering={FadeInDown.duration(450)} style={{ alignItems: 'center' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="About the goal"
            onPress={() =>
              Alert.alert(
                'How much water?',
                'Most adults need about 2 litres a day. We work it out from about 33ml per kg of body weight, then add more for activity and hot weather. Food and other drinks count too.',
              )
            }
            style={styles.caption}
          >
            <Txt weight="bold" size={13} color="rgba(255,255,255,0.9)">
              {caption}
            </Txt>
            <InfoIcon color="rgba(255,255,255,0.9)" />
          </Pressable>
          <Animated.View style={popStyle}>
            <Txt weight="black" size={58} color={colors.white} style={styles.goalText}>
              {formatNumber(shown, units)}
              {units}
            </Txt>
          </Animated.View>
          <Txt weight="extrabold" size={16} color={colors.white}>
            Calculate your goal
          </Txt>
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(120).duration(450)} style={styles.rows}>
          <Row
            label={profile.sex ? (profile.sex === 'female' ? 'Female' : 'Male') : 'Sex'}
            icon={<SexIcon />}
            onPress={() => setProfile({ sex: profile.sex === 'female' ? 'male' : 'female' })}
          />
          <Row label={weightLabel} icon={<WeightIcon />} onPress={() => setSheet('weight')} />
          <Row
            label={ACTIVITY_LABEL[profile.activity]}
            icon={<ActivityIcon />}
            onPress={() => setProfile({ activity: nextActivity[profile.activity] })}
          />
          <Row
            label={goalMode === 'common' && profile.climate === 'mild' ? 'Temperature' : CLIMATE_LABEL[profile.climate]}
            icon={<TempIcon />}
            onPress={() => setProfile({ climate: nextClimate[profile.climate] })}
          />
          <Pressable accessibilityRole="button" hitSlop={10} onPress={() => setSheet('custom')} style={{ marginTop: 10 }}>
            <Txt weight="black" size={12} color={colors.white} align="center" style={{ letterSpacing: 1.2 }}>
              CUSTOM GOAL
            </Txt>
          </Pressable>
        </Animated.View>
      </View>

      <View style={{ paddingHorizontal: 24, paddingBottom: Math.max(insets.bottom, 16) + 12 }}>
        <PillButton
          testID="goal-continue"
          label={editing ? 'Save goal' : 'Continue'}
          background={colors.white}
          color={colors.tealDark}
          onPress={finish}
        />
      </View>

      {sheet === 'weight' && (
        <StepperSheet
          title="Your weight"
          value={metric ? Math.round(profile.weightKg ?? 70) : Math.round((profile.weightKg ?? 70) / KG_PER_LB)}
          min={metric ? 30 : 66}
          max={metric ? 200 : 440}
          step={1}
          format={(v) => `${v} ${metric ? 'kg' : 'lb'}`}
          onCancel={() => setSheet(null)}
          onDone={(v) => {
            setProfile({ weightKg: metric ? v : v * KG_PER_LB });
            setSheet(null);
          }}
        />
      )}
      {sheet === 'custom' && (
        <StepperSheet
          title="Daily goal"
          value={metric ? goalMl : Math.round(goalMl / ML_PER_OZ)}
          min={metric ? MIN_GOAL_ML : Math.ceil(MIN_GOAL_ML / ML_PER_OZ)}
          max={metric ? MAX_GOAL_ML : Math.floor(MAX_GOAL_ML / ML_PER_OZ)}
          step={metric ? 50 : 1}
          format={(v) => (metric ? formatAmount(v, 'ml') : `${v}oz`)}
          onCancel={() => setSheet(null)}
          onDone={(v) => {
            update({ goalMl: metric ? v : Math.round((v * ML_PER_OZ) / 10) * 10, goalMode: 'custom' });
            setSheet(null);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.goalBg, overflow: 'hidden' },
  top: { height: 48, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: 24 },
  swimmer: { position: 'absolute', left: 0 },
  body: { flex: 1, justifyContent: 'center', paddingTop: 90 },
  caption: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  goalText: {
    letterSpacing: -1.5,
    textShadowColor: 'rgba(0,80,100,0.25)',
    textShadowOffset: { width: 0, height: 3 },
    textShadowRadius: 0,
  },
  rows: { gap: 10, marginTop: 26, paddingHorizontal: 40 },
  row: {
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.goalRow,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
});
