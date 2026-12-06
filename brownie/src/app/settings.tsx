import { router } from 'expo-router';
import React from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { CapySwim } from '@/components/art/CapySwim';
import { SheetHeader } from '@/components/SheetHeader';
import { ChevronIcon } from '@/components/ui/Icons';
import { tap } from '@/components/ui/PillButton';
import { Txt } from '@/components/ui/Txt';
import { disableReminders, enableReminders } from '@/lib/reminders';
import { useStore } from '@/lib/store';
import type { Units } from '@/lib/units';
import { formatAmount } from '@/lib/units';
import { colors } from '@/theme';

function Row({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => {
        tap();
        onPress();
      }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.line }]}
    >
      <Txt weight="extrabold" size={15} color={danger ? '#D94848' : colors.ink}>
        {label}
      </Txt>
      <ChevronIcon />
    </Pressable>
  );
}

function confirm(title: string, message: string, action: string, onYes: () => void) {
  if (Platform.OS === 'web') {
    if (globalThis.confirm?.(`${title}\n\n${message}`)) onYes();
    return;
  }
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: action, style: 'destructive', onPress: onYes },
  ]);
}

export default function Settings() {
  const { state, update, clearToday } = useStore();
  const { goalMl, goalMode, units, remindersOn } = state;
  const caption =
    goalMode === 'common' ? 'Common goal' : goalMode === 'custom' ? 'Custom goal' : 'Your goal';

  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <SheetHeader title="Settings" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 12 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change goal"
          onPress={() => {
            tap();
            router.push('/goal-edit');
          }}
          style={styles.goalCard}
        >
          <View style={styles.goalArt}>
            <CapySwim size={120} paddling={false} />
          </View>
          <Txt weight="black" size={34} color={colors.white} style={{ letterSpacing: -0.8 }}>
            {formatAmount(goalMl, units)}
          </Txt>
          <Txt weight="bold" size={12} color="rgba(255,255,255,0.9)">
            {caption} · Change weight, activity or climate
          </Txt>
        </Pressable>

        <View style={styles.group}>
          <View style={styles.row}>
            <Txt weight="extrabold" size={15}>
              Units
            </Txt>
            <View style={styles.segment}>
              {(['ml', 'oz'] as Units[]).map((u) => (
                <Pressable
                  key={u}
                  accessibilityRole="button"
                  accessibilityState={{ selected: units === u }}
                  onPress={() => {
                    tap();
                    update({ units: u });
                  }}
                  style={[styles.segItem, units === u && styles.segOn]}
                >
                  <Txt weight="extrabold" size={13} color={units === u ? colors.ink : colors.inkFaint}>
                    {u}
                  </Txt>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={styles.row}>
            <Txt weight="extrabold" size={15}>
              Smart reminders
            </Txt>
            <Switch
              accessibilityLabel="Smart reminders"
              value={remindersOn}
              trackColor={{ true: colors.teal, false: '#DADDE3' }}
              thumbColor="#FFFFFF"
              onValueChange={async (on) => {
                tap();
                if (on) {
                  const ok = await enableReminders();
                  update({ remindersOn: ok });
                  if (!ok && Platform.OS !== 'web') {
                    Alert.alert('Reminders are off', 'Allow notifications for Brownie in your phone settings to get nudges.');
                  }
                } else {
                  await disableReminders();
                  update({ remindersOn: false });
                }
              }}
            />
          </View>
        </View>

        <View style={styles.group}>
          <Row label="Add or edit beverages" onPress={() => router.push('/beverages')} />
          <Row
            label="Clear today's drinks"
            onPress={() => confirm("Clear today's drinks?", 'Everything you logged today will be removed.', 'Clear', clearToday)}
          />
          <Row
            label="Replay onboarding"
            onPress={() => {
              update({ onboarded: false });
              if (router.canDismiss()) router.dismissAll();
              router.replace('/welcome');
            }}
          />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  goalCard: {
    backgroundColor: colors.teal,
    borderRadius: 24,
    padding: 18,
    paddingTop: 70,
    overflow: 'hidden',
  },
  goalArt: { position: 'absolute', top: 6, left: 12 },
  group: { backgroundColor: colors.card, borderRadius: 20, overflow: 'hidden' },
  row: {
    minHeight: 54,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  segment: { flexDirection: 'row', backgroundColor: '#E6E8EC', borderRadius: 12, padding: 3 },
  segItem: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 9 },
  segOn: { backgroundColor: colors.white },
});
