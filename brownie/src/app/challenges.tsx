import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { SheetHeader } from '@/components/SheetHeader';
import { Txt } from '@/components/ui/Txt';
import { challenges } from '@/lib/stats';
import { useStore } from '@/lib/store';
import { colors } from '@/theme';

export default function Challenges() {
  const { state, today } = useStore();
  const list = challenges(today, state.goalMl, state.units);
  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <SheetHeader title="Healthy challenges" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 12 }}>
        <Txt weight="bold" size={13} color={colors.inkSoft} align="center">
          Small daily habits that keep Brownie happy. They reset every morning.
        </Txt>
        {list.map((c, i) => (
          <Animated.View key={c.id} entering={FadeInDown.delay(80 * i)} style={[styles.card, c.done && styles.cardDone]}>
            <Svg width={34} height={34} viewBox="0 0 34 34">
              <Circle cx={17} cy={17} r={15} fill={c.done ? colors.teal : colors.white} stroke={c.done ? colors.teal : '#E2C9A6'} strokeWidth={2.5} />
              {c.done && <Path d="M10 17.5 L15 22 L24 12" stroke="#fff" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" fill="none" />}
            </Svg>
            <View style={{ flex: 1 }}>
              <Txt weight="black" size={16}>
                {c.title}
              </Txt>
              <Txt weight="semibold" size={13} color={colors.inkSoft}>
                {c.body}
              </Txt>
            </View>
            <Txt weight="extrabold" size={12} color={c.done ? colors.tealDark : colors.creamInk}>
              {c.done ? 'Done' : c.progress}
            </Txt>
          </Animated.View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderRadius: 20,
    backgroundColor: colors.cream,
  },
  cardDone: { backgroundColor: colors.tealSoft },
});
