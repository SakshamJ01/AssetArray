import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleProp, ViewStyle } from "react-native";
import { useReducedMotion } from "./useReducedMotion";

interface ScreenTransitionProps {
  children: React.ReactNode;
  triggerKey: string;
  style?: StyleProp<ViewStyle>;
  duration?: number;
  distance?: number;
  fill?: boolean;
}

export const ScreenTransition: React.FC<ScreenTransitionProps> = ({
  children,
  triggerKey,
  style,
  duration = 220,
  distance = 8,
  fill = true,
}) => {
  const reducedMotion = useReducedMotion();
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const slideAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reducedMotion) {
      fadeAnim.setValue(1);
      slideAnim.setValue(0);
      return;
    }
    fadeAnim.setValue(0);
    slideAnim.setValue(distance);

    const animation = Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [distance, duration, fadeAnim, reducedMotion, slideAnim, triggerKey]);

  return (
    <Animated.View
      style={[
        fill && { flex: 1 },
        style,
        {
          opacity: fadeAnim,
          transform: [{ translateY: slideAnim }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
};
