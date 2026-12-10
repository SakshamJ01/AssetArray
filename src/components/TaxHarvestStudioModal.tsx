import React, { useEffect } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { TAX_AVAILABILITY } from "../../backend/tax/availability";
import type { AppTheme } from "../theme";

interface TaxHarvestStudioModalProps {
  visible: boolean;
  theme: AppTheme;
  onClose: () => void;
}

export function TaxHarvestStudioModal({ visible, theme, onClose }: TaxHarvestStudioModalProps) {
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onClose]);

  if (!visible) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
        <View
          accessibilityViewIsModal
          style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
        >
          <Text accessibilityRole="header" style={[styles.heading, { color: theme.colors.textPrimary }]}>
            Tax harvesting unavailable
          </Text>
          <Text style={{ color: theme.colors.textSecondary }}>{TAX_AVAILABILITY.message}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close Tax Harvesting dialog"
            onPress={onClose}
            style={styles.button}
          >
            <Text style={{ color: theme.colors.brand }}>Close</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  card: { width: "100%", maxWidth: 420, padding: 20, gap: 12, borderWidth: 1, borderRadius: 12 },
  heading: { fontSize: 18, fontWeight: "700" },
  button: { alignSelf: "flex-end", padding: 10 },
});
