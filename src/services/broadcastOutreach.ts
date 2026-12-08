import type { BroadcastChannel, Client } from "../types/wealth";

export type DraftChannel = Exclude<BroadcastChannel, "Preferred">;
export type OutreachClient = Pick<Client, "id" | "name" | "preferredChannel" | "email" | "phone">;
export type OutreachRecipient = { clientId: string; channel: BroadcastChannel; ready: boolean };
export type OutreachDelivery = { clientId: string; channel: BroadcastChannel; status: "prepared" | "skipped" | "handoff_requested"; deliveryId: string };
export type OutreachCampaign = { campaignId: string; deliveries: OutreachDelivery[] };

export function recipientContact(client: OutreachClient, choice: BroadcastChannel): { channel: BroadcastChannel; address: string } {
  const channel = choice === "Preferred"
    ? client.preferredChannel === "Phone" ? "Preferred" : client.preferredChannel
    : choice;
  if (channel === "Email") {
    const email = client.email.trim();
    return { channel, address: email.length <= 254 && /^[a-z\d._+-]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(email) ? email : "" };
  }
  if (channel === "SMS" || channel === "WhatsApp") {
    const phone = client.phone.trim();
    const digits = phone.replace(/\D/g, "");
    const valid = /^\+?[\d(). -]+$/.test(phone) && digits.length >= 7 && digits.length <= 15;
    if (channel === "WhatsApp" && (!phone.startsWith("+") || digits.startsWith("0"))) return { channel, address: "" };
    return { channel, address: valid ? (phone.startsWith("+") ? "+" : "") + digits : "" };
  }
  return { channel, address: "" };
}

export function buildOutreachDraft(client: OutreachClient, choice: BroadcastChannel, template: string) {
  const { channel, address } = recipientContact(client, choice);
  const message = template.trim();
  if (!message || message.length > 3000) throw new Error("Enter a message of 1 to 3,000 characters.");
  if (/[{}]/.test(message.replace(/\{ClientName\}/gi, ""))) {
    throw new Error("Only the {ClientName} placeholder is supported.");
  }
  if (!address || channel === "Preferred") return { clientId: client.id, channel, ready: false, url: "" };

  const body = encodeURIComponent(message.replace(/\{ClientName\}/gi, () => client.name));
  const url = channel === "Email"
    ? "mailto:" + encodeURIComponent(address).replace("%40", "@") +
      "?subject=" + encodeURIComponent("AssetArray advisory message") + "&body=" + body
    : channel === "SMS"
      ? "sms:" + address + "?body=" + body
      : "whatsapp://send?phone=" + address.slice(1) + "&text=" + body;
  return { clientId: client.id, channel, ready: true, url };
}
