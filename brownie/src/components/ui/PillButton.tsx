import * as Haptics from 'expo-haptics';
import React from 'react';
import { Platform, Pressable, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { colors } from '@/theme';
import { Txt } from './Txt';

export function tap() {
  if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

/** Rounded button that dips when pressed. */
export function PillButton({
  label,
  onPress,
  background = colors.black,
  color = colors.white,
  height = 56,
  fontSize = 17,
  uppercase = false,
  style,
  left,
  disabled,
  shadow = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  background?: string;
  color?: string;
  height?: number;
  fontSize?: number;
  uppercase?: boolean;
  style?: StyleProp<ViewStyle>;
  left?: React.ReactNode;
  disabled?: boolean;
  shadow?: boolean;
  testID?: string;
}) {
  const scale = useSharedValue(1);
  const a = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[a, style]}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        onPressIn={() => scale.set(withSpring(0.95, { damping: 15, stiffness: 400 }))}
        onPressOut={() => scale.set(withSpring(1, { damping: 12, stiffness: 300 }))}
        onPress={() => {
          tap();
          onPress();
        }}
        style={{
          height,
          borderRadius: height / 2,
          backgroundColor: background,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 8,
          paddingHorizontal: 24,
          opacity: disabled ? 0.5 : 1,
          ...(shadow
            ? {
                shadowColor: background,
                shadowOpacity: 0.35,
                shadowRadius: 12,
                shadowOffset: { width: 0, height: 6 },
                elevation: 6,
              }
            : null),
        }}
      >
        {left}
        <Txt weight="extrabold" size={fontSize} color={color} style={uppercase ? { letterSpacing: 0.8 } : undefined}>
          {uppercase ? label.toUpperCase() : label}
        </Txt>
      </Pressable>
    </Animated.View>
  );
}
