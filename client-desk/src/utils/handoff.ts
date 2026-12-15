import type { ContactChannel, ContactConsent } from "../api/types";

export interface HandoffAvailability {
  canCall: boolean;
  canWhatsApp: boolean;
  callHref: string | null;
  whatsAppHref: string | null;
  disabledReason: string | null;
}

export interface PendingHandoff {
  clientId: string;
  clientDisplayName: string;
  channel: ContactChannel;
  taskId?: string;
  taskVersion?: number;
  taskTitle?: string;
  openedAt: number;
}

export function normalizeDialableDigits(phone?: string | null): string {
  if (!phone) return "";
  const digits = phone.replace(/[^\d+]/g, "");
  const numericOnly = digits.replace(/\+/g, "");
  if (numericOnly.length < 7 || numericOnly.length > 15) return "";
  return digits.startsWith("+") ? digits : `+91${numericOnly.length === 10 ? numericOnly : numericOnly}`;
}

export function normalizeWhatsAppDigits(phone?: string | null): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function evaluateHandoffAvailability(params: {
  phone?: string | null;
  contactConsent?: ContactConsent | null;
  clientName?: string;
}): HandoffAvailability {
  if (params.contactConsent === false || params.contactConsent === "OPTED_OUT") {
    return {
      canCall: false,
      canWhatsApp: false,
      callHref: null,
      whatsAppHref: null,
      disabledReason: "Client has opted out of direct calls/WhatsApp",
    };
  }

  const dialable = normalizeDialableDigits(params.phone);
  const waDigits = normalizeWhatsAppDigits(params.phone);

  if (!dialable || !waDigits) {
    return {
      canCall: false,
      canWhatsApp: false,
      callHref: null,
      whatsAppHref: null,
      disabledReason: "No valid phone number on file",
    };
  }

  const greeting = params.clientName
    ? `Hello ${params.clientName}, checking in from AssetArray Client Desk.`
    : "Hello, checking in from AssetArray Client Desk.";

  return {
    canCall: true,
    canWhatsApp: true,
    callHref: `tel:${dialable}`,
    whatsAppHref: `https://wa.me/${waDigits}?text=${encodeURIComponent(greeting)}`,
    disabledReason: null,
  };
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, "_") || "export.csv";
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => {
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  }, 1000);
}

export function triggerIcsDownload(filename: string, icsContent: string): void {
  const safeName =
    filename.replace(/[^A-Za-z0-9._-]/g, "_") || "client-desk-calendar.ics";
  const blob = new Blob([icsContent], { type: "text/calendar;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => {
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  }, 1000);
}

export function buildWhatsAppDraftHref(
  phone?: string | null,
  message?: string,
  contactConsent?: ContactConsent | null
): string | null {
  if (contactConsent === false || contactConsent === "OPTED_OUT") return null;
  const waDigits = normalizeWhatsAppDigits(phone);
  if (!waDigits) return null;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(message || "")}`;
}

export function buildMailtoDraftHref(
  email?: string | null,
  subject?: string,
  body?: string,
  contactConsent?: ContactConsent | null
): string | null {
  if (contactConsent === false || contactConsent === "OPTED_OUT") return null;
  const trimmed = (email || "").trim();
  if (!trimmed || !trimmed.includes("@")) return null;
  const params = new URLSearchParams();
  if (subject) params.set("subject", subject);
  if (body) params.set("body", body);
  const query = params.toString();
  return query ? `mailto:${trimmed}?${query}` : `mailto:${trimmed}`;
}
