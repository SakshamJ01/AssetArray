import CryptoJS from "crypto-js";
import { Directory, File, Paths } from "expo-file-system";
import { newPinSalt } from "../../services/pinCrypto";
import { storageService } from "./storage";

const pointerKey = (key: string) => key + ":native-file";

function vaultDirectory() {
  return new Directory(Paths.document, "assetarray-encrypted-vault");
}

function recordFile(key: string, generation: string) {
  if (!/^[a-f0-9]{32}$/.test(generation)) throw new Error("The local vault file reference could not be verified.");
  return new File(vaultDirectory(), CryptoJS.SHA256(key).toString() + "-" + generation + ".sealed");
}

function removeEncryptedGeneration(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {
    // An unreferenced encrypted generation can remain when file cleanup fails.
  }
}

export const vaultRecordStorage = {
  async getItem(key: string) {
    const pointer = pointerKey(key);
    const generation = await storageService.getItem(pointer);
    if (generation === null) return storageService.getItem(key);
    try {
      return await recordFile(key, generation).text();
    } catch (error) {
      const latest = await storageService.getItem(pointer);
      if (latest === null || latest === generation) throw error;
      return recordFile(key, latest).text();
    }
  },
  async setItem(key: string, ciphertext: string) {
    const pointer = pointerKey(key);
    const prior = await storageService.getItem(pointer);
    const previousFile = prior === null ? null : recordFile(key, prior);
    const generation = newPinSalt();
    const file = recordFile(key, generation);
    try {
      vaultDirectory().create({ intermediates: true, idempotent: true });
      file.create();
      file.write(ciphertext);
      if (await file.text() !== ciphertext) throw new Error("Local storage did not confirm the encrypted PDF bytes.");
      if (await storageService.getItem(pointer) !== prior) throw new Error("The vault file changed. Retry the operation.");
      await storageService.setItem(pointer, generation);
      if (await storageService.getItem(pointer) !== generation) throw new Error("Local storage did not confirm the vault change.");
    } catch (error) {
      // A failed pointer response can still mean the update was committed. Keep
      // the generation whenever the app cannot disprove that it is referenced.
      const observed = await storageService.getItem(pointer).catch(() => undefined);
      if (observed !== undefined && observed !== generation) removeEncryptedGeneration(file);
      throw error;
    }
    if (previousFile) removeEncryptedGeneration(previousFile);
    else {
      // Remove the superseded inline ciphertext only after the file is readable.
      await storageService.removeItem(key).catch(() => undefined);
    }
  },
};
