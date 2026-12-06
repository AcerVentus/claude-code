import React from 'react';
import { Text, type TextProps, type TextStyle } from 'react-native';
import { colors, fonts } from '@/theme';

type Weight = keyof typeof fonts;

export function Txt({
  weight = 'bold',
  size = 16,
  color = colors.ink,
  align,
  style,
  ...rest
}: TextProps & { weight?: Weight; size?: number; color?: string; align?: TextStyle['textAlign'] }) {
  return (
    <Text
      allowFontScaling={false}
      {...rest}
      style={[{ fontFamily: fonts[weight], fontSize: size, color, textAlign: align }, style]}
    />
  );
}
