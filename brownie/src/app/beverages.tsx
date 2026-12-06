import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { SheetHeader } from '@/components/SheetHeader';
import { Vessel } from '@/components/art/Vessel';
import { tap } from '@/components/ui/PillButton';
import { Txt } from '@/components/ui/Txt';
import { CATEGORIES, DRINKS, type DrinkCategory, drinkSubtitle } from '@/lib/drinks';
import { useStore } from '@/lib/store';
import { colors } from '@/theme';

export default function Beverages() {
  const { state, update } = useStore();
  const [cat, setCat] = useState<DrinkCategory | 'all'>('all');
  const shown = DRINKS.filter((d) => cat === 'all' || d.category === cat);

  const toggle = (id: string, on: boolean) =>
    update((s) => {
      const set = new Set(s.enabledDrinks);
      if (on) set.add(id);
      else if (set.size > 1) set.delete(id); // keep at least one drink
      return { enabledDrinks: DRINKS.map((d) => d.id).filter((x) => set.has(x)) };
    });

  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <SheetHeader title="Beverages" />
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {CATEGORIES.map((c) => {
            const on = c.id === cat;
            const count = c.id === 'all' ? DRINKS.length : DRINKS.filter((d) => d.category === c.id).length;
            return (
              <Pressable
                key={c.id}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => {
                  tap();
                  setCat(c.id);
                }}
                style={[styles.chip, on && { backgroundColor: colors.ink }]}
              >
                <Txt weight="extrabold" size={13} color={on ? colors.white : colors.inkSoft}>
                  {c.label}
                  {c.id === 'all' ? ` ${count}` : ''}
                </Txt>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }}>
        {shown.map((d) => {
          const on = state.enabledDrinks.includes(d.id);
          return (
            <Animated.View key={d.id} entering={FadeIn.duration(200)} layout={LinearTransition} style={styles.row}>
              <Vessel kind={d.vessel} color={d.color} size={26} />
              <View style={{ flex: 1 }}>
                <Txt weight="extrabold" size={15}>
                  {d.name}
                </Txt>
                <Txt weight="semibold" size={12} color={colors.inkFaint}>
                  {drinkSubtitle(d)}
                </Txt>
              </View>
              <Txt weight="extrabold" size={13} color={colors.inkSoft} style={{ marginRight: 8 }}>
                {d.hydration}%
              </Txt>
              <Switch
                accessibilityLabel={`Show ${d.name}`}
                value={on}
                trackColor={{ true: colors.teal, false: '#DADDE3' }}
                thumbColor="#FFFFFF"
                onValueChange={(v) => {
                  tap();
                  toggle(d.id, v);
                }}
              />
            </Animated.View>
          );
        })}
        <Txt weight="semibold" size={12} color={colors.inkFaint} align="center" style={{ marginTop: 16, lineHeight: 18 }}>
          Hydration % is how much of each drink counts toward your goal. Drinks you switch on appear on the home screen.
        </Txt>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 8, paddingHorizontal: 20, paddingBottom: 12 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.card },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});
