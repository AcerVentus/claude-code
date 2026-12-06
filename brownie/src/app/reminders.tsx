import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CapyFront } from '@/components/art/CapyFront';
import { AppBadge, Bushes, Sky, Skyline } from '@/components/art/Scenery';
import { PillButton, tap } from '@/components/ui/PillButton';
import { Txt } from '@/components/ui/Txt';
import { enableReminders } from '@/lib/reminders';
import { useStore } from '@/lib/store';
import { colors } from '@/theme';

const NUDGES = [
  { title: 'Time to drink your water!', time: '8:15 AM' },
  { title: 'Water reduces stress', time: '10:30 AM' },
  { title: '1 glass left. You got this!', time: '6:40 PM' },
];

const LEAP_MS = 2600;

/** Brownie springs out of the bushes, hangs in the air, and drops back. */
function LeapingCapy({ cardH, size }: { cardH: number; size: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(
      withSequence(
        withTiming(0, { duration: 0 }),
        withDelay(250, withTiming(1, { duration: LEAP_MS - 250, easing: Easing.linear })),
      ),
      -1,
      false,
    );
  }, [t]);

  const style = useAnimatedStyle(() => {
    const p = t.value;
    // 0–0.12 crouch, 0.12–0.7 flight (parabola), 0.7–1 hidden in the bushes.
    const hidden = size * 0.95;
    // Peak just below the notification banner.
    const peak = Math.max(0, cardH * 0.88 - size * 1.15 - 84);
    let y = hidden;
    let sx = 1;
    let sy = 1;
    let rot = 0;
    if (p < 0.12) {
      const k = p / 0.12;
      y = hidden - size * 0.15 * Math.sin(k * Math.PI * 0.5);
      sy = 1 - 0.08 * k;
      sx = 1 + 0.06 * k;
    } else if (p < 0.7) {
      const k = (p - 0.12) / 0.58;
      const arc = 4 * k * (1 - k);
      y = hidden - (hidden + peak) * arc;
      sy = k < 0.15 ? 1.08 - (k / 0.15) * 0.08 : 1;
      sx = k < 0.15 ? 0.94 + (k / 0.15) * 0.06 : 1;
      rot = Math.sin(k * Math.PI * 2) * 6;
    }
    return {
      transform: [{ translateY: y }, { rotate: `${rot}deg` }, { scaleX: sx }, { scaleY: sy }],
    };
  });

  return (
    <Animated.View pointerEvents="none" style={[styles.leaper, { bottom: 0, marginLeft: -size / 2 }, style]}>
      <CapyFront size={size} pose="leap" />
    </Animated.View>
  );
}

function Banner({ index }: { index: number }) {
  const n = NUDGES[index % NUDGES.length];
  const y = useSharedValue(-90);
  useEffect(() => {
    y.value = -90;
    y.value = withSequence(withTiming(-90, { duration: 120 }), withSpring(0, { damping: 14, stiffness: 160 }));
  }, [index, y]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  return (
    <Animated.View style={[styles.banner, style]}>
      <AppBadge size={28} />
      <Txt weight="extrabold" size={13} style={{ flex: 1 }} numberOfLines={1}>
        {n.title}
      </Txt>
      <Txt weight="semibold" size={11} color={colors.inkFaint}>
        {n.time}
      </Txt>
    </Animated.View>
  );
}

/** 03 · Reminders — leaps out of the bushes. */
export default function Reminders() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { update } = useStore();
  const [nudge, setNudge] = useState(0);
  const [busy, setBusy] = useState(false);

  const cardW = width - 48;
  const cardH = Math.min(cardW * 1.08, height * 0.5);
  const capy = Math.min(cardW * 0.5, 200);

  useEffect(() => {
    const id = setInterval(() => setNudge((i) => i + 1), LEAP_MS);
    return () => clearInterval(id);
  }, []);

  const next = () => router.push('/goal');

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
      <View style={styles.top}>
        <Pressable
          accessibilityRole="button"
          hitSlop={12}
          onPress={() => {
            tap();
            next();
          }}
        >
          <Txt weight="extrabold" size={12} color={colors.inkFaint} style={{ letterSpacing: 1 }}>
            SKIP
          </Txt>
        </Pressable>
      </View>

      <Animated.View entering={FadeInDown.duration(450)} style={{ alignItems: 'center' }}>
        <Txt weight="black" size={28}>
          Smart Reminders
        </Txt>
        <Txt weight="bold" size={14} color={colors.inkSoft} style={{ marginTop: 6 }}>
          Healthy nudges when you forget to drink water
        </Txt>
      </Animated.View>

      <View style={styles.middle}>
        <Animated.View entering={FadeIn.delay(150).duration(500)} style={[styles.card, { width: cardW, height: cardH }]}>
          <View style={StyleSheet.absoluteFill}>
            <Sky width={cardW} height={cardH} />
          </View>
          <View style={[styles.abs, { bottom: cardH * 0.18 }]}>
            <Skyline width={cardW} height={cardH * 0.34} />
          </View>
          <View style={[styles.abs, { left: cardW / 2, top: 0, bottom: cardH * 0.12 }]}>
            <LeapingCapy cardH={cardH} size={capy} />
          </View>
          <View style={[styles.abs, { bottom: 0 }]}>
            <Bushes width={cardW} height={cardH * 0.3} />
          </View>
          <View style={styles.bannerWrap}>
            <Banner index={nudge} />
          </View>
        </Animated.View>
        <View style={styles.pointer} />
      </View>

      <PillButton
        testID="remind-me"
        label="Remind me to drink water"
        style={{ marginHorizontal: 24 }}
        disabled={busy}
        onPress={async () => {
          setBusy(true);
          const ok = await enableReminders();
          update({ remindersOn: ok });
          setBusy(false);
          next();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.white },
  top: { height: 48, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: 24 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: {
    borderRadius: 30,
    overflow: 'hidden',
    backgroundColor: '#CDEFFC',
    borderWidth: 4,
    borderColor: '#EAF7FD',
  },
  abs: { position: 'absolute', left: 0, right: 0 },
  leaper: { position: 'absolute', left: 0 },
  bannerWrap: { position: 'absolute', top: 14, left: 14, right: 14 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderRadius: 18,
    paddingVertical: 10,
    paddingHorizontal: 12,
    shadowColor: '#0B3C7A',
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  pointer: {
    width: 22,
    height: 22,
    backgroundColor: '#3FA548',
    transform: [{ rotate: '45deg' }],
    marginTop: -14,
    borderRadius: 4,
  },
});
