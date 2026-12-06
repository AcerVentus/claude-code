import { router } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { colors } from '@/theme';
import { tap } from './ui/PillButton';
import { Txt } from './ui/Txt';

export function SheetHeader({ title }: { title: string }) {
  return (
    <View style={styles.header}>
      <Txt weight="black" size={18}>
        {title}
      </Txt>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        testID={`close-${title.toLowerCase().replace(/\s+/g, '-')}`}
        hitSlop={12}
        onPress={() => {
          tap();
          if (router.canGoBack()) router.back();
        }}
        style={styles.close}
      >
        <Svg width={12} height={12} viewBox="0 0 12 12">
          <Path d="M2 2 L10 10 M10 2 L2 10" stroke={colors.ink} strokeWidth={2.2} strokeLinecap="round" />
        </Svg>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { height: 64, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  close: {
    position: 'absolute',
    right: 18,
    top: 16,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
