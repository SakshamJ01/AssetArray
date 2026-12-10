import { useState, useEffect, useCallback } from "react";
import { Platform, Alert } from "react-native";
import { storageService } from "../platform/storage";
import { triggerSuccessHaptic } from "../services/haptics";
import {
  isPinLocked,
  recordPinFailure,
  clearPinFailures,
  pinLockDelayMs,
} from "../services/pinCrypto";
import {
  createDeskPinVerifier,
  deskPinStorageKey,
  matchesDeskPin,
  type DeskPinVerifier,
} from "../services/deskPin";
import { AuthSession } from "../types/wealth";

/** @deprecated Legacy plaintext PIN key; never written. Only purged on setup/reset. */
export const PIN_KEY = "asset_array_pin";

export interface UseInactivityLockOptions {
  authSession: AuthSession | null;
  lockScope?: string;
  onLock?: () => void;
  inactivityTimeoutMs?: number;
}

export function useInactivityLock({
  authSession,
  lockScope,
  onLock,
  inactivityTimeoutMs = 15 * 60 * 1000, // 15 minutes canonical
}: UseInactivityLockOptions) {
  const [pinVerifier, setPinVerifier] = useState<DeskPinVerifier | null>(null);
  const [storedPin, setStoredPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState("");
  const [pinSetup, setPinSetup] = useState("");
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [lockedDueToInactivity, setLockedDueToInactivity] = useState(false);
  const [isFirstLoginPinSetupOpen, setIsFirstLoginPinSetupOpen] = useState(false);

  const resolvedScope =
    lockScope ||
    (authSession?.user?.firmId && authSession?.user?.id
      ? `${authSession.user.firmId}:${authSession.user.id}`
      : null);

  // Inactivity auto-lock listener
  useEffect(() => {
    if (!isUnlocked || !authSession) return;
    let timer: any = null;

    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setLockedDueToInactivity(true);
        setIsUnlocked(false);
        onLock?.();
      }, inactivityTimeoutMs);
    };

    resetTimer();

    if (Platform.OS === "web" && typeof window !== "undefined") {
      const events = ["mousemove", "mousedown", "keydown", "scroll", "touchstart"];
      events.forEach((evt) => window.addEventListener(evt, resetTimer, { passive: true }));
      return () => {
        if (timer) clearTimeout(timer);
        events.forEach((evt) => window.removeEventListener(evt, resetTimer));
      };
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [isUnlocked, authSession, inactivityTimeoutMs, onLock]);

  const handleSaveNewDeskPin = useCallback(async (newPin: string) => {
    const verifier = createDeskPinVerifier(newPin);
    await storageService.removeSecureItem(PIN_KEY).catch(() => undefined);
    if (resolvedScope) {
      await storageService.setSecureItem(deskPinStorageKey(resolvedScope), JSON.stringify(verifier));
    }
    setPinVerifier(verifier);
    setStoredPin(null);
    setIsFirstLoginPinSetupOpen(false);
    await triggerSuccessHaptic();
    if (Platform.OS !== "web") {
      Alert.alert("PIN Updated", "Your personal desk PIN is now configured.");
    }
  }, [resolvedScope]);

  const setupPinAction = useCallback(async () => {
    let verifier: DeskPinVerifier;
    try {
      verifier = createDeskPinVerifier(pinSetup);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Use 4 to 6 digits and avoid common PINs or repeated digits.";
      if (Platform.OS !== "web") {
        Alert.alert("Invalid PIN", msg);
      }
      return;
    }
    await storageService.removeSecureItem(PIN_KEY).catch(() => undefined);
    if (resolvedScope) {
      await storageService.setSecureItem(deskPinStorageKey(resolvedScope), JSON.stringify(verifier));
    }
    setPinVerifier(verifier);
    setStoredPin(null);
    setPinSetup("");
    setLockedDueToInactivity(false);
    setIsUnlocked(true);
  }, [pinSetup, resolvedScope]);

  const unlockAction = useCallback(() => {
    if (isPinLocked()) {
      const waitSec = Math.max(1, Math.ceil(pinLockDelayMs() / 1000));
      const msg = `Desk is temporarily locked due to repeated incorrect PIN attempts. Please wait ${waitSec} second${waitSec === 1 ? "" : "s"}.`;
      if (Platform.OS !== "web") {
        Alert.alert("Desk Locked", msg);
      }
      return;
    }

    if (pinVerifier && matchesDeskPin(pinInput, pinVerifier)) {
      clearPinFailures();
      setLockedDueToInactivity(false);
      setIsUnlocked(true);
      setPinInput("");
      return;
    }

    const { count, lockedUntil } = recordPinFailure();
    if (lockedUntil > Date.now()) {
      const waitSec = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000));
      const msg = `Incorrect PIN. Desk is locked for ${waitSec} seconds due to repeated failed attempts.`;
      if (Platform.OS !== "web") {
        Alert.alert("Desk Locked", msg);
      }
    } else {
      const remaining = 5 - (count % 5);
      const msg = `Incorrect PIN. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining before lockout.`;
      if (Platform.OS !== "web") {
        Alert.alert("Access Denied", msg);
      }
    }
  }, [pinInput, pinVerifier]);

  const resetLock = useCallback(() => {
    setPinVerifier(null);
    setStoredPin(null);
    setLockedDueToInactivity(false);
    setIsUnlocked(false);
    setPinInput("");
    void storageService.removeSecureItem(PIN_KEY).catch(() => undefined);
    if (resolvedScope) {
      void storageService.removeSecureItem(deskPinStorageKey(resolvedScope)).catch(() => undefined);
    }
  }, [resolvedScope]);

  return {
    storedPin,
    setStoredPin,
    pinInput,
    setPinInput,
    pinSetup,
    setPinSetup,
    isUnlocked,
    setIsUnlocked,
    lockedDueToInactivity,
    setLockedDueToInactivity,
    isFirstLoginPinSetupOpen,
    setIsFirstLoginPinSetupOpen,
    handleSaveNewDeskPin,
    setupPinAction,
    unlockAction,
    resetLock,
  };
}
