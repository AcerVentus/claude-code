import * as Haptics from 'expo-haptics';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  FadeIn,
  type SharedValue,
  FadeOut,
  SlideInDown,
  SlideOutDown,
  useAnimatedProps,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, ClipPath, Defs, G, Path } from 'react-native-svg';
import { EMPTY, VESSELS, Vessel } from '@/components/art/Vessel';
import { PillButton, tap } from '@/components/ui/PillButton';
import { Txt } from '@/components/ui/Txt';
import { type Drink, DRINKS, getDrink, hydrationLabel, isLight } from '@/lib/drinks';
import { useStore } from '@/lib/store';
import { formatAmount, formatNumber } from '@/lib/units';
import { colors } from '@/theme';

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const VB_W = 120;
const VB_H = 160;

function surfacePath(level: number, top: number, bottom: number, phase: number, amp: number): string {
  'worklet';
  const y = bottom - (bottom - top) * level;
  let d = `M-10 ${y.toFixed(1)}`;
  for (let x = -10; x <= VB_W + 10; x += 6) {
    const wy = y + Math.sin(x * 0.09 + phase) * amp + Math.sin(x * 0.05 - phase * 0.7) * amp * 0.5;
    d += `L${x} ${wy.toFixed(2)}`;
  }
  return d + `L${VB_W + 10} ${VB_H + 10}L-10 ${VB_H + 10}Z`;
}

function Bubble({
  index: i,
  level,
  phase,
  top,
  bottom,
}: {
  index: number;
  level: SharedValue<number>;
  phase: SharedValue<number>;
  top: number;
  bottom: number;
}) {
  const props = useAnimatedProps(() => {
    const surface = bottom - (bottom - top) * level.value;
    const span = Math.max(0, bottom - 8 - surface);
    const t = ((phase.value / 3.2) * (0.35 + i * 0.08) + i * 0.27) % 1;
    return {
      cy: bottom - 8 - span * t,
      cx: 38 + i * 15 + Math.sin(phase.value + i) * 3,
      opacity: level.value > 0.04 ? 0.7 * (1 - t) : 0,
    };
  });
  return <AnimatedCircle animatedProps={props} r={2 + (i % 2)} fill="#FFFFFF" />;
}

/** The big drink container with animated liquid, bubbles and a drag handle. */
function BigVessel({
  drink,
  level,
  width,
}: {
  drink: Drink;
  level: SharedValue<number>;
  width: number;
}) {
  const g = VESSELS[drink.vessel];
  const height = (width * VB_H) / VB_W;
  const phase = useSharedValue(0);
  const slosh = useSharedValue(2.5);
  const lv = level;
  // Worklets get plain numbers, not the geometry object (it holds render functions).
  const top = g.top;
  const bottom = g.bottom;

  useFrameCallback((f) => {
    'worklet';
    phase.value = (f.timeSinceFirstFrame / 1000) * 3.2;
  });

  // Slosh harder for a moment whenever the level changes.
  useEffect(() => {
    slosh.value = withSequence(withTiming(5, { duration: 120 }), withTiming(2.2, { duration: 900 }));
  }, [drink.id, slosh]);

  const liquid = useAnimatedProps(() => ({
    d: surfacePath(lv.value, top, bottom, phase.value, slosh.value),
  }));
  const highlight = useAnimatedProps(() => ({
    d: surfacePath(lv.value, top, bottom, phase.value + 1.4, slosh.value * 0.7),
  }));

  const handleStyle = useAnimatedStyle(() => {
    const y = bottom - (bottom - top) * lv.value;
    return { transform: [{ translateY: (y / VB_H) * height - 17 }] };
  });

  return (
    <View style={{ width, height }}>
      <Svg width={width} height={height} viewBox={`0 0 ${VB_W} ${VB_H}`}>
        <Defs>
          <ClipPath id="bigInner">
            <Path d={g.inner} />
          </ClipPath>
        </Defs>
        {g.back?.(drink.color)}
        <Path d={g.inner} fill={EMPTY} />
        <G clipPath="url(#bigInner)">
          <AnimatedPath animatedProps={highlight} fill={drink.color} opacity={0.45} />
          <AnimatedPath animatedProps={liquid} fill={drink.color} />
          {[0, 1, 2, 3].map((i) => (
            <Bubble key={i} index={i} level={lv} phase={phase} top={top} bottom={bottom} />
          ))}
        </G>
        {g.front?.(drink.color)}
      </Svg>
      <Animated.View pointerEvents="none" style={[styles.handle, { left: width / 2 - 17 }, handleStyle]}>
        <Svg width={34} height={34} viewBox="0 0 34 34">
          <Circle cx={17} cy={17} r={15} fill="#FFFFFF" opacity={0.92} />
          <Circle cx={17} cy={17} r={15} fill="none" stroke={isLight(drink.color) ? colors.teal : drink.color} strokeWidth={2.2} />
          <Path
            d="M12 14 L17 9.5 L22 14 M12 20 L17 24.5 L22 20"
            stroke={isLight(drink.color) ? colors.teal : drink.color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </Svg>
      </Animated.View>
    </View>
  );
}

function DrinkPicker({
  current,
  onPick,
  onClose,
  bottom,
}: {
  current: string;
  onPick: (id: string) => void;
  onClose: () => void;
  bottom: number;
}) {
  const { state } = useStore();
  const list = DRINKS.filter((d) => state.enabledDrinks.includes(d.id) || d.id === current);
  return (
    <>
      <Animated.View entering={FadeIn} exiting={FadeOut} style={styles.scrim}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close drink list" />
      </Animated.View>
      <Animated.View
        entering={SlideInDown.springify().damping(18)}
        exiting={SlideOutDown.duration(200)}
        style={[styles.picker, { paddingBottom: bottom + 16 }]}
      >
        <Txt weight="black" size={18} align="center" style={{ marginBottom: 12 }}>
          Pick a drink
        </Txt>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 12 }}>
          {list.map((d) => (
            <Pressable
              key={d.id}
              accessibilityRole="button"
              accessibilityLabel={d.name}
              onPress={() => {
                tap();
                onPick(d.id);
              }}
              style={[styles.pickItem, d.id === current && { backgroundColor: colors.tealSoft }]}
            >
              <Vessel kind={d.vessel} color={d.color} size={38} />
              <Txt weight="extrabold" size={10} color={colors.inkSoft} style={{ marginTop: 4 }}>
                {d.short.toUpperCase()}
              </Txt>
            </Pressable>
          ))}
        </ScrollView>
      </Animated.View>
    </>
  );
}

/**
 * Pour a drink: drag the level in the glass (or tap a preset), then add it.
 * Used for the onboarding's first sip and for every drink from the home screen.
 */
export function PourScreen({
  initialDrink,
  onDone,
  onClose,
}: {
  initialDrink: string;
  onDone: () => void;
  onClose: () => void;
}) {
  const { state, addDrink } = useStore();
  const units = state.units;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [drinkId, setDrinkId] = useState(initialDrink);
  const drink = getDrink(drinkId);
  const [amount, setAmount] = useState(drink.presets[1]);
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  const level = useSharedValue(0);

  const vesselW = Math.min(width * 0.44, (height * 0.36 * VB_W) / VB_H);
  const vesselH = (vesselW * VB_H) / VB_W;

  useEffect(() => {
    if (adding) return;
    level.value = withSpring(amount / drink.max, { damping: 14, stiffness: 120 });
  }, [amount, drink.max, level, adding]);

  // Dragging: up adds, down removes; snaps to 10 ml.
  const amountRef = useRef(amount);
  useEffect(() => {
    amountRef.current = amount;
  }, [amount]);
  const startAmount = useRef(0);
  const pxPerMl = useMemo(() => {
    const g = VESSELS[drink.vessel];
    return (((g.bottom - g.top) / VB_H) * vesselH) / drink.max;
  }, [drink, vesselH]);

  const pan = usePanGesture({
    runOnJS: true,
    minDistance: 2,
    onBegin: () => {
      startAmount.current = amountRef.current;
    },
    onUpdate: (e) => {
      const next = Math.round((startAmount.current - e.translationY / pxPerMl) / 10) * 10;
      const clamped = Math.max(10, Math.min(drink.max, next));
      setAmount((prev) => {
        if (prev !== clamped && Platform.OS !== 'web' && clamped % 50 === 0) {
          Haptics.selectionAsync().catch(() => {});
        }
        return clamped;
      });
    },
  });

  const add = () => {
    if (adding) return;
    setAdding(true);
    addDrink(drink.id, amount);
    if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    // Gulp it down, then move on.
    level.set(withTiming(0, { duration: 650, easing: Easing.in(Easing.quad) }));
    setTimeout(onDone, 700);
  };

  const pick = (id: string) => {
    const d = getDrink(id);
    setDrinkId(id);
    setAmount(d.presets[1]);
    setPicking(false);
  };

  const light = isLight(drink.color);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={12}
          onPress={() => {
            tap();
            onClose();
          }}
          style={styles.close}
        >
          <Svg width={14} height={14} viewBox="0 0 14 14">
            <Path d="M2 2 L12 12 M12 2 L2 12" stroke={colors.ink} strokeWidth={2.4} strokeLinecap="round" />
          </Svg>
        </Pressable>
      </View>

      <View style={styles.center}>
        <GestureDetector gesture={pan}>
          <View collapsable={false} style={{ paddingHorizontal: 30, paddingVertical: 10 }}>
            <Animated.View key={drink.id} entering={FadeIn.duration(250)}>
              <BigVessel drink={drink} level={level} width={vesselW} />
            </Animated.View>
          </View>
        </GestureDetector>

        <View style={styles.amountRow}>
          <Txt weight="black" size={46} style={{ letterSpacing: -1 }}>
            {formatNumber(amount, units)}
          </Txt>
          <Txt weight="black" size={22} style={{ marginBottom: 7, marginLeft: 1 }}>
            {units}
          </Txt>
        </View>
        <Txt weight="bold" size={14} color={colors.inkSoft}>
          {hydrationLabel(drink)}
        </Txt>

        <View style={styles.chips}>
          {drink.presets.map((p) => {
            const on = p === amount;
            return (
              <Pressable
                key={p}
                accessibilityRole="button"
                accessibilityLabel={formatAmount(p, units)}
                onPress={() => {
                  tap();
                  setAmount(p);
                }}
                style={[styles.chip, on && { backgroundColor: light ? colors.tealSoft : `${drink.color}22` }]}
              >
                <Txt weight="extrabold" size={13} color={on ? (light ? colors.tealDark : drink.color) : colors.inkFaint}>
                  {formatAmount(p, units)}
                </Txt>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change drink"
          onPress={() => setPicking(true)}
          style={styles.side}
        >
          <Vessel kind={drink.vessel} color={drink.color} size={24} />
        </Pressable>
        <PillButton
          testID="add-drink"
          label={`+ ${drink.name}`}
          uppercase
          background={drink.color}
          color={light ? colors.ink : colors.white}
          height={50}
          fontSize={15}
          shadow
          onPress={add}
          disabled={adding}
          style={{ minWidth: 150 }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="More drinks"
          onPress={() => setPicking(true)}
          style={styles.side}
        >
          <Svg width={20} height={6} viewBox="0 0 20 6">
            <Circle cx={3} cy={3} r={2.4} fill={colors.inkFaint} />
            <Circle cx={10} cy={3} r={2.4} fill={colors.inkFaint} />
            <Circle cx={17} cy={3} r={2.4} fill={colors.inkFaint} />
          </Svg>
        </Pressable>
      </View>

      {picking && (
        <DrinkPicker current={drink.id} onPick={pick} onClose={() => setPicking(false)} bottom={insets.bottom} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.white },
  topBar: { height: 56, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: 18 },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 40 },
  handle: { position: 'absolute', top: 0, width: 34, height: 34 },
  amountRow: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 18 },
  chips: { flexDirection: 'row', gap: 8, marginTop: 18 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.card },
  bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 22 },
  side: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(20,22,28,0.35)' },
  picker: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.white,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 20,
  },
  pickItem: { alignItems: 'center', paddingVertical: 10, paddingHorizontal: 8, borderRadius: 16, minWidth: 66 },
});
