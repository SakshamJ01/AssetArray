import React, { useEffect } from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { AppTheme } from "../../theme";
import { Client } from "../../types/wealth";
import releaseContract from "../../../backend/releaseContract.json";

export interface ClientPortalModalProps {
  visible: boolean;
  onClose: () => void;
  theme: AppTheme;
  client: Client | null;
  advisorName?: string;
}

export const ClientPortalModal: React.FC<ClientPortalModalProps> = (props) => {
  if (!props.visible) return null;
  return <ClientPortalModalContent {...props} />;
};

const ClientPortalModalContent: React.FC<ClientPortalModalProps> = ({
  visible,
  onClose,
  theme,
  client,
}) => {
  useEffect(() => {
    if (!visible) return;
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [visible, onClose]);

  const investorPortalEnabled = Boolean(releaseContract?.features?.investorPortal);

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      onRequestClose={onClose}
    >
      <View style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}>
        <View
          accessibilityViewIsModal={true}
          accessibilityLabel="Investor client portal unavailable"
          style={[
            styles.dialog,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[styles.heading, { color: theme.colors.textPrimary }]}>
              Investor portal unavailable
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close Investor Portal modal"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Text style={[styles.closeText, { color: theme.colors.textSecondary }]}>✕</Text>
            </Pressable>
          </View>

          <Text style={[styles.body, { color: theme.colors.textSecondary }]}>
            {investorPortalEnabled
              ? "Investor portal access requires verified client membership."
              : "Investor portal sharing and client-side rebalance approval links are disabled in this release (investorPortal: false) until verified server-side investor membership and session authentication are enabled."}
          </Text>

          {client ? (
            <View style={[styles.clientBox, { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border }]}>
              <Text style={[styles.clientName, { color: theme.colors.textPrimary }]}>
                {client.name}
              </Text>
              <Text style={[styles.clientMeta, { color: theme.colors.textMuted }]}>
                Use Advisor PDF Reports or Export Roster to share reviewed client summaries directly.
              </Text>
            </View>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close Investor Portal notice"
              onPress={onClose}
              style={[styles.closeAction, { borderColor: theme.colors.border }]}
            >
              <Text style={[styles.closeActionText, { color: theme.colors.brand }]}>Close</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  dialog: {
    width: "100%",
    maxWidth: 460,
    borderWidth: 1,
    borderRadius: 12,
    padding: 20,
    gap: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  heading: {
    fontSize: 18,
    fontWeight: "700",
    flex: 1,
  },
  closeBtn: {
    padding: 6,
    borderRadius: 8,
  },
  closeText: {
    fontSize: 16,
    fontWeight: "700",
  },
  body: {
    fontSize: 13,
    lineHeight: 20,
  },
  clientBox: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
  },
  clientName: {
    fontSize: 13,
    fontWeight: "700",
  },
  clientMeta: {
    fontSize: 12,
    lineHeight: 17,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginTop: 4,
  },
  closeAction: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  closeActionText: {
    fontSize: 13,
    fontWeight: "700",
  },
});
