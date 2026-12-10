import React, { useEffect, useState } from "react";
import {
  Modal,
  View,
  Text,
  TextInput,
  ScrollView,
  Pressable,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { AppTheme } from "../../theme";
import { HoldingDraft, ASSET_CLASS_OPTIONS } from "../../types/wealth";
import { FixedIncomeTermsEditor } from "./FixedIncomeTermsEditor";

export interface HoldingEditorModalProps {
  visible: boolean;
  isDesktop: boolean;
  portfolioMode: "add" | "edit";
  holdingDraft: HoldingDraft;
  updateHoldingDraft: <K extends keyof HoldingDraft>(key: K, value: HoldingDraft[K]) => void;
  onClose: () => void;
  onSave: () => string | void;
  theme: AppTheme;
}

export const HoldingEditorModal: React.FC<HoldingEditorModalProps> = ({
  visible,
  isDesktop,
  portfolioMode,
  holdingDraft,
  updateHoldingDraft,
  onClose,
  onSave,
  theme,
}) => {
  const isDark = theme.colors.background === "#030712" || theme.colors.textPrimary === "#ffffff" || theme.colors.textPrimary === "#FFFFFF";
  const [error, setError] = useState("");
  useEffect(() => { if (!visible) setError(""); }, [visible]);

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
    <Modal visible={visible} transparent animationType={isDesktop ? "fade" : "slide"} onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        <View style={[styles.modalBackdrop, isDesktop && styles.modalBackdropCenter]}>
          <View accessibilityViewIsModal style={[styles.modalCard, isDesktop && styles.modalCardCenter, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <Text accessibilityRole="header" style={[styles.modalTitle, { color: theme.colors.textPrimary }]}>
              {portfolioMode === "add" ? "Add portfolio item" : "Edit portfolio item"}
            </Text>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <TextInput
                value={holdingDraft.assetName}
                onChangeText={(value) => updateHoldingDraft("assetName", value)}
                placeholder="Asset name"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                style={[styles.input, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              <Text style={[styles.inputLabel, { color: theme.colors.textSecondary }]}>Asset class</Text>
              <View style={styles.optionRow}>
                {ASSET_CLASS_OPTIONS.map((option) => {
                  const active = holdingDraft.assetClass === option;
                  return (
                    <Pressable
                      key={option}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      style={[styles.optionChip, active ? styles.optionChipActive : null]}
                      onPress={() => updateHoldingDraft("assetClass", option)}
                    >
                      <Text
                        style={[
                          styles.optionChipText,
                          active ? styles.optionChipTextActive : null,
                        ]}
                      >
                        {option}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                value={holdingDraft.ticker}
                onChangeText={(value) => updateHoldingDraft("ticker", value)}
                placeholder="Ticker / ISIN (optional)"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                autoCapitalize="characters"
                style={[styles.input, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              <TextInput
                value={holdingDraft.quantity}
                onChangeText={(value) => updateHoldingDraft("quantity", value)}
                placeholder="Quantity"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                keyboardType="numeric"
                style={[styles.input, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              <TextInput
                value={holdingDraft.investedValue}
                onChangeText={(value) => updateHoldingDraft("investedValue", value)}
                placeholder="Invested value"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                keyboardType="numeric"
                style={[styles.input, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              <TextInput
                value={holdingDraft.currentValue}
                onChangeText={(value) => updateHoldingDraft("currentValue", value)}
                placeholder="Current market value"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                keyboardType="numeric"
                style={[styles.input, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              <TextInput
                value={holdingDraft.targetWeight}
                onChangeText={(value) => updateHoldingDraft("targetWeight", value)}
                placeholder="Target weight %"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                keyboardType="numeric"
                style={[styles.input, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              <TextInput
                value={holdingDraft.notes}
                onChangeText={(value) => updateHoldingDraft("notes", value)}
                placeholder="Notes"
                placeholderTextColor={isDark ? "#7f90a8" : "#64748b"}
                multiline
                style={[styles.input, styles.notesInput, { color: theme.colors.textPrimary, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceStrong }]}
              />
              {holdingDraft.assetClass === "Bonds" ? (
                <FixedIncomeTermsEditor value={holdingDraft.fixedIncomeTerms} theme={theme}
                  onChange={terms => updateHoldingDraft("fixedIncomeTerms", terms)} />
              ) : null}
            </ScrollView>
            {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{error}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel holding edit"
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={styles.modalSecondary}
                onPress={onClose}
              >
                <Text style={[styles.modalSecondaryText, { color: theme.colors.textSecondary }]}>Cancel</Text>
              </Pressable>
              <Pressable
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={[styles.primaryButton, { backgroundColor: theme.colors.brand }]}
                accessibilityRole="button"
                onPress={() => setError(onSave() ?? "")}
              >
                <Text style={[styles.primaryButtonText, { color: "#030712" }]}>Save Holding</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.65)",
  },
  modalBackdropCenter: {
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  modalCard: {
    maxHeight: "90%",
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    padding: 24,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.1)",
    backgroundColor: "#0D1524",
  },
  modalCardCenter: {
    width: "100%",
    maxWidth: 580,
    maxHeight: "85%",
    borderRadius: 12,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    borderColor: "rgba(224, 168, 76, 0.25)",
    backgroundColor: "#0D1524",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 24 },
    shadowOpacity: 0.55,
    shadowRadius: 40,
    elevation: 20,
  },
  modalTitle: {
    color: "#F8FAFC",
    fontSize: 20,
    fontWeight: "700",
    marginBottom: 12,
  },
  modalActions: {
    flexDirection: "row",
    gap: 12,
    marginTop: 10,
  },
  modalSecondary: {
    flex: 1,
    backgroundColor: "#111C2E",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
    paddingVertical: 12,
    alignItems: "center",
  },
  modalSecondaryText: {
    color: "#CBD5E1",
    fontWeight: "700",
  },
  primaryButton: {
    flex: 1,
    backgroundColor: "#E0A84C",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButtonText: {
    color: "#030712",
    fontWeight: "800",
    fontSize: 14,
  },
  input: {
    backgroundColor: "#111C2E",
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: "#F8FAFC",
    fontSize: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
  },
  notesInput: {
    minHeight: 80,
    textAlignVertical: "top",
  },
  inputLabel: {
    color: "#94A3B8",
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 6,
    marginTop: 4,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  optionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 12,
  },
  optionChip: {
    backgroundColor: "#111C2E",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
  },
  optionChipActive: {
    backgroundColor: "rgba(224, 168, 76, 0.15)",
    borderColor: "rgba(224, 168, 76, 0.45)",
  },
  optionChipText: {
    color: "#94A3B8",
    fontSize: 12,
    fontWeight: "600",
  },
  optionChipTextActive: {
    color: "#E0A84C",
    fontWeight: "700",
  },
});
