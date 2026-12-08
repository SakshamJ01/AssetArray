import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { deskPinStorageKey, parseDeskPinVerifier, type DeskPinVerifier } from "./deskPin";

export async function readDeskLock(scope: string) {
  const key = deskPinStorageKey(scope);
  return parseDeskPinVerifier(await (Platform.OS === "web" ? AsyncStorage.getItem(key) : SecureStore.getItemAsync(key)));
}

export async function saveDeskLock(scope: string, verifier: DeskPinVerifier) {
  const key = deskPinStorageKey(scope);
  const value = JSON.stringify(verifier);
  if (Platform.OS === "web") await AsyncStorage.setItem(key, value);
  else await SecureStore.setItemAsync(key, value);
}

export async function removeDeskLock(scope: string) {
  const key = deskPinStorageKey(scope);
  if (Platform.OS === "web") await AsyncStorage.removeItem(key);
  else await SecureStore.deleteItemAsync(key);
}
