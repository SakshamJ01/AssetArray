import React from "react";
import { View, Text, StyleSheet, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useNetworkStatus } from "../services/network";

interface SyncBadgeProps {
  isSyncing?: boolean;
  syncState?: string;
  hasError?: boolean;
}

export interface SyncBadgePresentation {
  statusText: "Syncing..." | "Offline" | "Sync Error" | "Synced" | "Local Only";
  badgeColor: string;
  iconName: keyof typeof Ionicons.glyphMap;
}

export function resolveSyncBadgePresentation(
  isSyncing: boolean,
  isOnline: boolean,
  syncState: string = "",
  hasError: boolean = false
): SyncBadgePresentation {
  const normalized = (syncState || "").trim().toLowerCase();
  const isFailed =
    hasError ||
    normalized.includes("failed") ||
    normalized.includes("error") ||
    normalized.includes("still unavailable");

  const isLocalOrUnconnected =
    !normalized ||
    normalized.includes("offline only") ||
    normalized.includes("not connected") ||
    normalized === "local" ||
    normalized === "local only" ||
    normalized.includes("local roster check") ||
    normalized.includes("login required");

  const isConfirmedSynced =
    !isFailed &&
    !isLocalOrUnconnected &&
    (normalized === "synced" ||
      normalized === "vault synced" ||
      normalized.includes("encrypted backup pushed") ||
      (normalized.includes("backup revision") && normalized.includes("restored")) ||
      normalized.includes("auth active"));

  if (isSyncing) {
    return {
      statusText: "Syncing...",
      badgeColor: "#3b82f6",
      iconName: "sync",
    };
  }
  if (!isOnline) {
    return {
      statusText: "Offline",
      badgeColor: "#f0b44d",
      iconName: "cloud-offline",
    };
  }
  if (isFailed) {
    return {
      statusText: "Sync Error",
      badgeColor: "#ef4444",
      iconName: "alert-circle",
    };
  }
  if (isConfirmedSynced) {
    return {
      statusText: "Synced",
      badgeColor: "#11c49b",
      iconName: "cloud-done",
    };
  }
  return {
    statusText: "Local Only",
    badgeColor: "#94a3b8",
    iconName: "laptop-outline",
  };
}

export const SyncBadge: React.FC<SyncBadgeProps> = ({
  isSyncing = false,
  syncState = "",
  hasError = false,
}) => {
  const { isOnline } = useNetworkStatus();
  const { badgeColor, statusText, iconName } = resolveSyncBadgePresentation(
    isSyncing,
    isOnline,
    syncState,
    hasError
  );

  return (
    <View
      accessibilityLabel={`Sync status: ${statusText}`}
      style={[styles.container, { borderColor: badgeColor }]}
    >
      {isSyncing ? (
        <ActivityIndicator size="small" color={badgeColor} style={styles.spinner} />
      ) : (
        <Ionicons name={iconName} size={14} color={badgeColor} style={styles.icon} />
      )}
      <Text style={[styles.text, { color: badgeColor }]}>{statusText}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: "rgba(255, 255, 255, 0.05)",
  },
  spinner: {
    marginRight: 4,
    transform: [{ scale: 0.7 }],
  },
  icon: {
    marginRight: 4,
  },
  text: {
    fontSize: 11,
    fontWeight: "600",
  },
});
