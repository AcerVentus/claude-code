import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import { CapyFill } from '@/components/CapyFill';
import { CapyFront } from '@/components/art/CapyFront';
import { Vessel } from '@/components/art/Vessel';
import { ChevronIcon, DropIcon, MenuIcon, TrophyIcon } from '@/components/ui/Icons';
import { tap } from '@/components/ui/PillButton';
import { Txt } from '@/components/ui/Txt';
import { DRINKS, getDrink } from '@/lib/drinks';
import { challenges, hydrationOf, layers, streak } from '@/lib/stats';
import { useStore } from '@/lib/store';
import { formatAmount, formatNumber } from '@/lib/units';
import { colors } from '@/theme';

function StreakBadge({ days }: { days: number }) {
  return (
    <View accessibilityLabel={`${days} day streak`} style={styles.streak}>
      <Svg width={36} height={36} viewBox="0 0 36 36" style={StyleSheet.absoluteFill}>
        <Circle cx={18} cy={18} r={16} fill={colors.teal} />
        <Path d="M18 4 A14 14 0 0 1 31 13" stroke="#FFFFFF" strokeOpacity={0.6} strokeWidth={2.4} strokeLinecap="round" fill="none" />
      </Svg>
      <Txt weight="black" size={14} color={colors.white}>
        {days}
      </Txt>
    </View>
  );
}

function timeOf(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** 05 · Home — pick a drink, pour it in. */
export default function Home() {
  const { state, today, removeEntry } = useStore();
  const { goalMl, units } = state;
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  const total = hydrationOf(today);
  const pct = Math.round((total / goalMl) * 100);
  const bands = useMemo(() => layers(today, goalMl), [today, goalMl]);
  const days = useMemo(() => streak(state.log, goalMl), [state.log, goalMl]);
  const list = useMemo(() => challenges(today, goalMl, units), [today, goalMl, units]);
  const done = list.filter((c) => c.done).length;
  const featured = list.find((c) => !c.done) ?? list[0];
  const drinks = DRINKS.filter((d) => state.enabledDrinks.includes(d.id));

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <StreakBadge days={days} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Settings"
          hitSlop={10}
          onPress={() => {
            tap();
            router.push('/settings');
          }}
          style={styles.menu}
        >
          <MenuIcon />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        showsVerticalScrollIndicator={false}
      >
        <Animated.View entering={FadeIn.duration(400)} style={styles.totals}>
          <Txt weight="black" size={44} color={colors.teal} style={{ letterSpacing: -1 }}>
            {formatNumber(total, units)}
            {units}
          </Txt>
          <View style={styles.subRow}>
            <Txt weight="bold" size={13} color={colors.inkSoft}>
              {pct >= 100 ? 'Goal reached! Brownie is full' : `Hydration · ${pct}% of your goal`}
            </Txt>
            <DropIcon />
          </View>
        </Animated.View>

        <View style={styles.fill}>
          <CapyFill layers={bands} height={Math.min(300, height * 0.34)} />
        </View>

        {today.length === 0 && (
          <Txt weight="bold" size={13} color={colors.inkFaint} align="center" style={{ marginBottom: 6 }}>
            Pick a drink, pour it in
          </Txt>
        )}

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.drinkRow}
        >
          {drinks.map((d, i) => (
            <Animated.View key={d.id} entering={FadeInDown.delay(60 * i).duration(350)}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Add ${d.name}`}
                onPress={() => {
                  tap();
                  router.push({ pathname: '/pour', params: { drink: d.id } });
                }}
                style={({ pressed }) => [styles.drink, pressed && { transform: [{ scale: 0.92 }] }]}
              >
                <Vessel kind={d.vessel} color={d.color} size={40} />
                <Txt weight="extrabold" size={9.5} color={colors.inkFaint} style={{ marginTop: 6, letterSpacing: 0.4 }}>
                  {d.short.toUpperCase()}
                </Txt>
              </Pressable>
            </Animated.View>
          ))}
        </ScrollView>

        <View style={styles.section}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              tap();
              router.push('/challenges');
            }}
            style={styles.challengePill}
          >
            <TrophyIcon />
            <Txt weight="extrabold" size={14} color={colors.creamInk}>
              3 healthy challenges
            </Txt>
            <ChevronIcon color={colors.creamInk} />
          </Pressable>
          <Txt weight="bold" size={12} color={colors.inkFaint} align="center" style={{ marginTop: 10 }}>
            Develop healthy daily habits {done}/3
          </Txt>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={featured.title}
            onPress={() => {
              tap();
              router.push('/challenges');
            }}
            style={styles.card}
          >
            <View style={{ flex: 1, gap: 4 }}>
              <Txt weight="black" size={10} color="rgba(255,255,255,0.7)" style={{ letterSpacing: 1 }}>
                {featured.done ? 'DONE TODAY' : "TODAY'S CHALLENGE"}
              </Txt>
              <Txt weight="black" size={20} color={colors.white}>
                {featured.title}
              </Txt>
              <Txt weight="semibold" size={12} color="rgba(255,255,255,0.85)">
                {featured.body}
              </Txt>
              <View style={styles.progress}>
                <Txt weight="extrabold" size={11} color={colors.brown}>
                  {featured.progress}
                </Txt>
              </View>
            </View>
            <View style={styles.cardArt}>
              <CapyFront size={104} pose="sip" />
            </View>
          </Pressable>
        </View>

        {today.length > 0 && (
          <View style={styles.section}>
            <Txt weight="black" size={17} style={{ marginBottom: 8 }}>
              Today
            </Txt>
            {[...today].reverse().map((e) => {
              const d = getDrink(e.drinkId);
              return (
                <Animated.View key={e.id} layout={LinearTransition} entering={FadeInDown.duration(300)} style={styles.entry}>
                  <Vessel kind={d.vessel} color={d.color} size={22} />
                  <View style={{ flex: 1 }}>
                    <Txt weight="extrabold" size={14}>
                      {d.name}
                    </Txt>
                    <Txt weight="semibold" size={12} color={colors.inkFaint}>
                      {timeOf(e.at)}
                    </Txt>
                  </View>
                  <Txt weight="extrabold" size={14} color={colors.inkSoft}>
                    {formatAmount(e.ml, units)}
                  </Txt>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${d.name}`}
                    hitSlop={10}
                    onPress={() => {
                      tap();
                      removeEntry(e.id);
                    }}
                    style={styles.remove}
                  >
                    <Svg width={10} height={10} viewBox="0 0 10 10">
                      <Path d="M1.5 1.5 L8.5 8.5 M8.5 1.5 L1.5 8.5" stroke={colors.inkFaint} strokeWidth={2} strokeLinecap="round" />
                    </Svg>
                  </Pressable>
                </Animated.View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.white },
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
  streak: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  menu: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  totals: { alignItems: 'center', marginTop: -6 },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  fill: { alignItems: 'center', marginTop: 14, marginBottom: 14 },
  drinkRow: { paddingHorizontal: 16, gap: 4 },
  drink: { alignItems: 'center', width: 70, paddingVertical: 6 },
  section: { paddingHorizontal: 20, marginTop: 18 },
  challengePill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.cream,
  },
  card: {
    marginTop: 14,
    borderRadius: 24,
    backgroundColor: colors.brown,
    padding: 18,
    paddingRight: 0,
    flexDirection: 'row',
    overflow: 'hidden',
    minHeight: 140,
  },
  cardArt: { width: 110, justifyContent: 'flex-end', alignItems: 'center', marginBottom: -34 },
  progress: {
    alignSelf: 'flex-start',
    marginTop: 8,
    backgroundColor: '#F6D9B8',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  remove: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
