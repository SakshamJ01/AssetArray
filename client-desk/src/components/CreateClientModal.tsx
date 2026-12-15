import React, { useEffect, useState } from "react";
import { createClient } from "../api/endpoints";
import { createIdempotencyKey } from "../api/client";
import type {
  ClientPriority,
  ContactChannel,
  CrmClient,
  LifecycleStatus,
} from "../api/types";
import { ErrorBanner, Modal } from "./ui";

export function CreateClientModal({
  open,
  onClose,
  onCreated,
  onOpenExisting,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (client: CrmClient) => void;
  onOpenExisting: (clientId: string) => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [city, setCity] = useState("");
  const [lifecycleStatus, setLifecycleStatus] = useState<LifecycleStatus>("LEAD");
  const [priority, setPriority] = useState<ClientPriority>("MEDIUM");
  const [preferredChannel, setPreferredChannel] = useState<ContactChannel>("CALL");
  const [contactConsent, setContactConsent] = useState<boolean>(true);
  const [tagsText, setTagsText] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<CrmClient[]>([]);
  const [createdClient, setCreatedClient] = useState<CrmClient | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey("client-create")
  );

  useEffect(() => {
    if (!open) return;
    setDisplayName("");
    setPhone("");
    setEmail("");
    setCity("");
    setLifecycleStatus("LEAD");
    setPriority("MEDIUM");
    setPreferredChannel("CALL");
    setContactConsent(true);
    setTagsText("");
    setNotes("");
    setError(null);
    setDuplicates([]);
    setCreatedClient(null);
    setIdempotencyKey(createIdempotencyKey("client-create"));
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!displayName.trim()) {
      setError("Client display name is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await createClient(
        {
          displayName: displayName.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          city: city.trim() || undefined,
          lifecycleStatus,
          priority,
          preferredChannel,
          contactConsent,
          tags,
          notes: notes.trim() || undefined,
        },
        idempotencyKey
      );
      if (res.duplicateCandidates && res.duplicateCandidates.length > 0) {
        setDuplicates(res.duplicateCandidates);
        setCreatedClient(res.client);
      } else {
        onCreated(res.client);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create client.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal open={open} title="Add New Client" onClose={onClose}>
      {createdClient ? (
        <div className="stack-md">
          <div className="banner banner-warn">
            <span>
              Client <strong>{createdClient.displayName}</strong> was saved, and potential
              matching records were found in your firm. Review before proceeding.
            </span>
          </div>
          <div className="stack-sm">
            {duplicates.map((dup) => (
              <div key={dup.id} className="card row-between">
                <div>
                  <strong>{dup.displayName}</strong>
                  <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    {dup.phone || "No phone"} · {dup.email || "No email"} · {dup.lifecycleStatus}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    onClose();
                    onOpenExisting(dup.id);
                  }}
                >
                  Open Existing
                </button>
              </div>
            ))}
          </div>
          <div className="row-between">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onCreated(createdClient);
                onClose();
              }}
            >
              Keep &amp; Open New Record
            </button>
          </div>
        </div>
      ) : (
        <form className="stack-md" onSubmit={handleSubmit}>
          {error && <ErrorBanner message={error} />}
          <label className="field">
            <span className="field-label">Full Name *</span>
            <input
              className="input"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., Meera Sharma"
              required
            />
          </label>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Phone</span>
              <input
                className="input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98..."
              />
            </label>
            <label className="field">
              <span className="field-label">Email</span>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
              />
            </label>
          </div>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Stage</span>
              <select
                className="select"
                value={lifecycleStatus}
                onChange={(e) => setLifecycleStatus(e.target.value as LifecycleStatus)}
              >
                <option value="LEAD">Lead</option>
                <option value="INTERESTED">Interested</option>
                <option value="ONBOARDING">Onboarding</option>
                <option value="ACTIVE">Active</option>
                <option value="DORMANT">Dormant</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Priority</span>
              <select
                className="select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as ClientPriority)}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </select>
            </label>
          </div>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Preferred Channel</span>
              <select
                className="select"
                value={preferredChannel}
                onChange={(e) => setPreferredChannel(e.target.value as ContactChannel)}
              >
                <option value="CALL">Call</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="EMAIL">Email</option>
                <option value="IN_PERSON">In-person</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Contact Consent</span>
              <select
                className="select"
                value={contactConsent ? "true" : "false"}
                onChange={(e) => setContactConsent(e.target.value === "true")}
              >
                <option value="true">Opted In (Calls &amp; WhatsApp allowed)</option>
                <option value="false">Opted Out</option>
              </select>
            </label>
          </div>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">City</span>
              <input
                className="input"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Mumbai"
              />
            </label>
            <label className="field">
              <span className="field-label">Interest Tags (comma separated)</span>
              <input
                className="input"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="Bonds, FD, Retirement"
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">Initial Notes</span>
            <textarea
              className="textarea"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Relationship context, preferred contact window..."
            />
          </label>
          <div className="row-between">
            <button type="button" className="btn" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? "Saving..." : "Save Client"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
