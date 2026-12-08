import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { AppTheme } from "../theme";

export function LegacyBackupRecoveryForm({ theme, onPreview }: {
  theme: AppTheme;
  onPreview: (oldPin: string, newPassphrase: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [oldPin, setOldPin] = useState("");
  const [newPassphrase, setNewPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const input = [styles.input, { borderColor: theme.colors.border, color: theme.colors.textPrimary }];
  return (
    <View style={styles.section}>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
        setOpen(!open);
        setOldPin("");
        setNewPassphrase("");
      }}>
        <Text style={[styles.action, { color: theme.colors.textPrimary }]}>{open ? "Hide older backup recovery" : "Recover an older PIN-keyed backup"}</Text>
      </Pressable>
      {open ? (
        <>
          <Text style={{ color: theme.colors.textSecondary }}>
            Recover a backup uploaded by this account using its original PIN. Choose a new passphrase of at least 16 characters.
          </Text>
          <TextInput accessibilityLabel="Original backup PIN" placeholder="Original backup PIN" secureTextEntry
            placeholderTextColor={theme.colors.textSecondary} editable={!busy} keyboardType="number-pad"
            maxLength={6} value={oldPin} onChangeText={setOldPin} style={input} />
          <TextInput accessibilityLabel="New backup passphrase" placeholder="New backup passphrase" secureTextEntry
            placeholderTextColor={theme.colors.textSecondary} editable={!busy} autoCapitalize="none" autoCorrect={false}
            maxLength={256} value={newPassphrase} onChangeText={setNewPassphrase} style={input} />
          <Pressable accessibilityRole="button" disabled={busy || !/^\d{4,6}$/.test(oldPin) || newPassphrase.trim().length < 16}
            onPress={() => {
              setBusy(true);
              setOldPin("");
              setNewPassphrase("");
              void onPreview(oldPin, newPassphrase).finally(() => setBusy(false));
            }}>
            <Text style={[styles.action, { color: theme.colors.textPrimary }]}>Review older backup migration</Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 12, gap: 8 },
  action: { textDecorationLine: "underline", fontWeight: "600", minHeight: 38, paddingVertical: 8 },
  input: { borderWidth: 1, borderRadius: 8, minHeight: 42, paddingHorizontal: 12 },
});
