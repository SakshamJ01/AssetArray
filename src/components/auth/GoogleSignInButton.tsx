import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { googleOrigins, productionWebOrigins } from "../../services/publicWebOrigins";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string }) => void;
            auto_select: boolean;
          }) => void;
          renderButton: (parent: HTMLElement, options: {
            theme: "filled_black";
            size: "large";
            text: "signin_with";
            width: number;
          }) => void;
        };
      };
    };
  }
}

const allowedOrigins = googleOrigins(process.env.EXPO_PUBLIC_GOOGLE_ALLOWED_ORIGINS);
const configuredClientId = process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID?.trim();
const productionClientId = "902530205082-pn6q621bbjfsdvofpp6svsuljss9ekk7.apps.googleusercontent.com";
let sdkRequest: Promise<void> | undefined;

function loadGoogleIdentityServices() {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (sdkRequest) return sdkRequest;
  sdkRequest = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.id = "google-gsi-client";
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.referrerPolicy = "strict-origin-when-cross-origin";
    script.onload = () => window.google?.accounts?.id ? resolve() : reject(new Error("Google Identity Services did not initialize."));
    script.onerror = () => reject(new Error("Google Identity Services could not load."));
    document.head.appendChild(script);
  }).catch(error => {
    sdkRequest = undefined;
    document.getElementById("google-gsi-client")?.remove();
    throw error;
  });
  return sdkRequest;
}

export function GoogleSignInButton({ onSuccess, onError, disabled = false }: {
  onSuccess: (idToken: string) => void;
  onError: (error: string) => void;
  disabled?: boolean;
}) {
  const origin = Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : "";
  const clientId = configuredClientId || (productionWebOrigins.includes(origin) ? productionClientId : "");
  const available = allowedOrigins.includes(origin) && Boolean(clientId);
  const container = useRef<HTMLDivElement | null>(null);
  const callbacks = useRef({ onSuccess, onError, disabled });
  callbacks.current = { onSuccess, onError, disabled };
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!available || !container.current) return;
    const element = container.current;
    let mounted = true;
    loadGoogleIdentityServices().then(() => {
      if (!mounted || !window.google?.accounts?.id) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        auto_select: false,
        callback(response) {
          if (!mounted || callbacks.current.disabled) return;
          if (response.credential) callbacks.current.onSuccess(response.credential);
          else callbacks.current.onError("Google sign-in did not return a credential.");
        },
      });
      window.google.accounts.id.renderButton(element, {
        theme: "filled_black", size: "large", text: "signin_with", width: 320,
      });
      setState("ready");
    }).catch(() => {
      if (mounted) setState("failed");
    });
    return () => {
      mounted = false;
      element.replaceChildren();
    };
  }, [available, clientId, attempt]);

  if (!origin) return null;
  if (!available) {
    return <Text style={styles.message}>Google sign-in is unavailable at {origin}. Use your AssetArray credentials.</Text>;
  }
  return (
    <View style={styles.wrapper}>
      {state === "loading" ? <ActivityIndicator color="#E0A84C" accessibilityLabel="Loading Google sign-in" /> : null}
      <div ref={container} inert={disabled} style={{
        display: state === "ready" ? "flex" : "none", justifyContent: "center", width: "100%",
        opacity: disabled ? 0.6 : 1,
      }} />
      {state === "failed" ? (
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => {
          setState("loading");
          setAttempt(value => value + 1);
        }}>
          <Text style={styles.message}>Retry loading Google sign-in</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { width: "100%", alignItems: "center", justifyContent: "center", minHeight: 44 },
  message: { color: "#A7B6CC", fontSize: 12, textAlign: "center", paddingVertical: 6 },
});
