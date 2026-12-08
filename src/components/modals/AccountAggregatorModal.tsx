import React from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import type { AppTheme } from "../../theme";

export interface AccountAggregatorModalProps {
  visible: boolean;
  onClose: () => void;
  onOpenStatementImport: () => void;
  theme: AppTheme;
}

export function AccountAggregatorModal({
  visible, onClose, onOpenStatementImport, theme,
}: AccountAggregatorModalProps) {
  if (!visible) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.dialog, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <Text accessibilityRole="header" style={[styles.heading, { color: theme.colors.textPrimary }]}>
            Account Aggregator unavailable
          </Text>
          <Text style={{ color: theme.colors.textSecondary }}>
            No verified Account Aggregator provider is configured. To add holdings, import a statement into a server portfolio.
          </Text>
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" onPress={onClose} style={styles.button}>
              <Text style={{ color: theme.colors.textPrimary }}>Close</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={onOpenStatementImport} style={styles.button}>
              <Text style={{ color: theme.colors.brand }}>Open statement import</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(3, 7, 18, 0.75)", justifyContent: "center", alignItems: "center", padding: 16 },
  dialog: { width: "100%", maxWidth: 440, borderWidth: 1, borderRadius: 12, padding: 20, gap: 12 },
  heading: { fontSize: 18, fontWeight: "700" },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end" },
  button: { padding: 10 },
});
