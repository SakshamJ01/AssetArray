/**
 * AssetArray 4.0 — Client Domain Model
 * Represents the individual legal/tax entity (PAN holder, KYC profile).
 * Reuses and is 100% backward-compatible with 3.3.x client attributes.
 */

class ClientModel {
  /**
   * Sanitizes and bounds a Client entity within a Firm tenant.
   */
  static sanitize(client, firmId) {
    if (!client) return null;
    const resolvedFirmId = typeof firmId === "string" && firmId.trim()
      ? firmId.trim()
      : (typeof client.firmId === "string" ? client.firmId.trim() : "");
    if (!resolvedFirmId) throw new Error("Client records require an explicit firmId.");
    return {
      id: String(client.id || `client_${Date.now()}`),
      firmId: resolvedFirmId,
      householdId: client.householdId ? String(client.householdId) : null,
      name: String(client.name || "Unnamed Client").trim(),
      email: client.email ? String(client.email).trim() : null,
      phone: client.phone ? String(client.phone).trim() : null,
      category: client.category || "HNI",
      riskProfile: client.riskProfile || "Moderate",
      riskProfileScore: typeof client.riskProfileScore === "number" ? client.riskProfileScore : 60,
      pan: client.pan ? String(client.pan).trim().toUpperCase() : null,
      taxStatus: ["Resident", "NRI", "HUF", "Corporate"].includes(client.taxStatus) ? client.taxStatus : "Resident",
      kycStatus: ["VERIFIED", "PENDING", "EXPIRED"].includes(client.kycStatus) ? client.kycStatus : "PENDING",
      status: ["Active", "Lead", "Inactive"].includes(client.status) ? client.status : "Lead",
      relationshipRole: client.relationshipRole || "PRIMARY", // PRIMARY, SPOUSE, CHILD, HUF_KARTA
      preferredChannel: client.preferredChannel || "Preferred",
      notes: client.notes ? String(client.notes).trim() : "",
      version: Number.isInteger(client.version) && client.version > 0 ? client.version : 1,
      createdAt: client.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  static toPublic(client) {
    if (!client) return null;
    const safe = this.sanitize(client, client.firmId);
    if (client.identityImport?.schemaVersion === 1) {
      for (const field of ["category", "riskProfile", "riskProfileScore", "taxStatus", "relationshipRole", "preferredChannel"]) {
        if (client[field] === undefined) safe[field] = null;
      }
    }
    // Serialization must not make a read look like a write or change source timestamps.
    safe.createdAt = client.createdAt || null;
    safe.updatedAt = client.updatedAt || null;
    safe.version = Number.isInteger(client.version) && client.version >= 0 ? client.version : 0;
    return safe;
  }
}

module.exports = { ClientModel };
