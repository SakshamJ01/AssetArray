import React, { useCallback, useEffect, useState } from "react";
import {
  createPortfolioLink,
  getClientLinkCandidates,
  getClientPortfolioSummary,
  resyncPortfolioLink,
  revokePortfolioLink,
} from "../../api/endpoints";
import type {
  CrmClient,
  CrmPortfolioLink,
  PortfolioCandidate,
  PortfolioLinkScope,
  PortfolioLinkStatus,
  PortfolioSummaryProjection,
} from "../../api/types";
import { Badge, EmptyState, ErrorBanner, Modal, StatusNotice } from "../../components/ui";
import { formatDateTimeIst, formatInrDecimal } from "../../utils/date";

const ALL_SCOPES: Array<{ scope: PortfolioLinkScope; label: string; hint: string }> = [
  {
    scope: "EVENT_DATES",
    label: "EVENT_DATES",
    hint: "Maturity, coupon, and review dates for reminder scheduling",
  },
  {
    scope: "MINIMAL_LABELS",
    label: "MINIMAL_LABELS",
    hint: "Minimal instrument labels on linked financial dates",
  },
  {
    scope: "SUMMARY",
    label: "SUMMARY",
    hint: "Permitted read-only portfolio summary (recorded value & cash)",
  },
];

function statusTone(status: PortfolioLinkStatus): "neutral" | "success" | "warn" | "danger" | "info" {
  switch (status) {
    case "ACTIVE":
      return "success";
    case "PENDING_SYNC":
    case "STALE":
      return "warn";
    case "ERROR":
    case "DENIED":
      return "danger";
    case "REVOKED":
    default:
      return "neutral";
  }
}

function formatMoneyValue(
  value: string | null | undefined,
  currency: string | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).trim();
  if (!cleaned) return null;
  if (!currency || !currency.trim()) return cleaned;
  const cur = currency.trim().toUpperCase();
  if (cur === "INR") {
    return formatInrDecimal(cleaned);
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return `${cur} ${cleaned}`;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: cur,
      maximumFractionDigits: 2,
    }).format(num);
  } catch {
    return `${cur} ${cleaned}`;
  }
}

export function PortfolioLinkPanel({
  client,
  portfolioLinks,
  onChanged,
  onNotify,
}: {
  client: CrmClient;
  portfolioLinks: CrmPortfolioLink[];
  onChanged: () => Promise<void> | void;
  onNotify: (msg: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);

  // Candidates & link creation state
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesLoaded, setCandidatesLoaded] = useState(false);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<PortfolioCandidate[]>([]);
  const [selectedPortfolioId, setSelectedPortfolioId] = useState<string>("");
  const [scopes, setScopes] = useState<PortfolioLinkScope[]>([
    "EVENT_DATES",
    "MINIMAL_LABELS",
    "SUMMARY",
  ]);
  const [consentRef, setConsentRef] = useState("");
  const [submittingLink, setSubmittingLink] = useState(false);

  // Link actions state
  const [resyncingId, setResyncingId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<CrmPortfolioLink | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  // Summary projection state
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summaryProjection, setSummaryProjection] = useState<PortfolioSummaryProjection | null>(null);

  const hasSummaryEligibleLink = portfolioLinks.some(
    (link) =>
      link.status !== "REVOKED" &&
      link.status !== "DENIED" &&
      link.scopes.includes("SUMMARY")
  );

  const loadSummary = useCallback(async () => {
    if (!hasSummaryEligibleLink) {
      setSummaryProjection(null);
      setSummaryError(null);
      return;
    }
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const projection = await getClientPortfolioSummary(client.id);
      setSummaryProjection(projection);
    } catch (err) {
      setSummaryError(
        err instanceof Error
          ? err.message
          : "AssetArray portfolio summary is currently unavailable."
      );
    } finally {
      setSummaryLoading(false);
    }
  }, [client.id, hasSummaryEligibleLink]);

  useEffect(() => {
    let active = true;
    if (!hasSummaryEligibleLink) {
      setSummaryProjection(null);
      setSummaryError(null);
      return;
    }
    (async () => {
      setSummaryLoading(true);
      setSummaryError(null);
      try {
        const projection = await getClientPortfolioSummary(client.id);
        if (active) setSummaryProjection(projection);
      } catch (err) {
        if (active) {
          setSummaryError(
            err instanceof Error
              ? err.message
              : "AssetArray portfolio summary is currently unavailable."
          );
        }
      } finally {
        if (active) setSummaryLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [client.id, hasSummaryEligibleLink, portfolioLinks]);

  async function handleLoadCandidates() {
    setCandidatesLoading(true);
    setCandidatesError(null);
    setError(null);
    try {
      const res = await getClientLinkCandidates(client.id);
      const list = res.candidates || [];
      setCandidates(list);
      setCandidatesLoaded(true);
      const firstUnlinked = list.find((c) => !c.alreadyLinked);
      setSelectedPortfolioId(firstUnlinked ? firstUnlinked.portfolioId : "");
    } catch (err) {
      setCandidatesError(
        err instanceof Error
          ? err.message
          : "AssetArray candidate lookup is currently unavailable."
      );
    } finally {
      setCandidatesLoading(false);
    }
  }

  async function handleAuthorizeAndLink(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const candidate = candidates.find((c) => c.portfolioId === selectedPortfolioId);
    if (!candidate) {
      setError("Please select an AssetArray candidate portfolio.");
      return;
    }
    if (scopes.length === 0) {
      setError("Select at least one authorization scope.");
      return;
    }
    if (!consentRef.trim()) {
      setError("Enter a client consent reference before linking.");
      return;
    }

    setSubmittingLink(true);
    try {
      await createPortfolioLink(client.id, {
        wealthClientId: candidate.wealthClientId,
        portfolioId: candidate.portfolioId,
        scopes,
        consentRef: consentRef.trim(),
      });
      setConsentRef("");
      setCandidates([]);
      setCandidatesLoaded(false);
      setSelectedPortfolioId("");
      onNotify(`Linked AssetArray portfolio "${candidate.portfolioName}".`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create portfolio link.");
    } finally {
      setSubmittingLink(false);
    }
  }

  async function handleResync(link: CrmPortfolioLink) {
    setError(null);
    setResyncingId(link.id);
    try {
      await resyncPortfolioLink(link.id);
      onNotify(`Resynced portfolio ${link.portfolioId}.`);
      await onChanged();
      if (link.scopes.includes("SUMMARY")) {
        await loadSummary();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resync portfolio link.");
      try {
        await onChanged();
      } catch {
        // Ignore secondary refresh error so the primary resync error remains visible.
      }
    } finally {
      setResyncingId(null);
    }
  }

  async function handleConfirmRevoke(e: React.FormEvent) {
    e.preventDefault();
    if (!revokeTarget) return;
    setError(null);
    setRevoking(true);
    try {
      await revokePortfolioLink(
        revokeTarget.id,
        revokeTarget.version,
        revokeReason.trim() || undefined
      );
      const revokedId = revokeTarget.portfolioId;
      setRevokeTarget(null);
      setRevokeReason("");
      onNotify(`Revoked portfolio link (${revokedId}).`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke portfolio link.");
    } finally {
      setRevoking(false);
    }
  }

  const activeLinks = portfolioLinks.filter(
    (l) => l.status !== "REVOKED" && l.status !== "DENIED"
  );

  const recordedValueFormatted =
    summaryProjection?.summary && summaryProjection.summary.totalRecordedValue !== null
      ? formatMoneyValue(
          summaryProjection.summary.totalRecordedValue,
          summaryProjection.summary.currency
        )
      : null;

  const cashBalanceFormatted =
    summaryProjection?.summary && summaryProjection.summary.cashBalance !== null
      ? formatMoneyValue(
          summaryProjection.summary.cashBalance,
          summaryProjection.summary.currency
        )
      : null;

  return (
    <div className="stack-md" aria-label="AssetArray Portfolio Link">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {/* Linked Portfolios Section */}
      <section className="card stack-md">
        <div className="row-between">
          <div>
            <h2 style={{ margin: 0, fontSize: 17 }}>Linked AssetArray Portfolios</h2>
            <p className="page-subtitle">
              Consent-scoped integration links. Revoking stops future syncs and cancels pending linked reminders while preserving manual records.
            </p>
          </div>
          <Badge tone={activeLinks.length > 0 ? "success" : "neutral"}>
            {activeLinks.length > 0 ? `${activeLinks.length} Active Link(s)` : "No Active Link"}
          </Badge>
        </div>

        {portfolioLinks.length === 0 ? (
          <EmptyState
            title="No AssetArray portfolios linked"
            description="Load authorized AssetArray candidates below to link a portfolio, or continue using manual Financial Dates and Tasks standalone."
          />
        ) : (
          <div className="stack-sm">
            {portfolioLinks.map((link) => {
              const isMutable = link.status !== "REVOKED" && link.status !== "DENIED";
              return (
                <article key={link.id} className="task-row">
                  <div className="row-between">
                    <div className="row-wrap">
                      <strong>Portfolio {link.portfolioId}</strong>
                      <Badge tone={statusTone(link.status)}>{link.status}</Badge>
                      <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        Wealth Client: {link.wealthClientId}
                      </span>
                    </div>
                    {isMutable && (
                      <div className="row-wrap">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={resyncingId === link.id || revoking}
                          onClick={() => void handleResync(link)}
                        >
                          {resyncingId === link.id ? "Resyncing..." : "Resync Now"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={revoking || resyncingId === link.id}
                          onClick={() => {
                            setRevokeTarget(link);
                            setRevokeReason("");
                          }}
                        >
                          Revoke Link
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="row-wrap">
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Scopes:</span>
                    {link.scopes.map((sc) => (
                      <Badge key={sc} tone="info">
                        {sc}
                      </Badge>
                    ))}
                  </div>

                  <div className="tabular-nums" style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    Consent Ref: <strong>{link.consentRef}</strong> · Linked:{" "}
                    {formatDateTimeIst(link.linkedAt)} · Last Synced:{" "}
                    {formatDateTimeIst(link.lastSyncedAt)}
                    {link.revokedAt ? ` · Revoked: ${formatDateTimeIst(link.revokedAt)}` : ""}
                  </div>

                  {link.lastError && (
                    <div className="banner banner-warn" role="status">
                      <span>Sync warning: {link.lastError}</span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Permitted Portfolio Summary Section */}
      {hasSummaryEligibleLink && (
        <section className="card stack-md" aria-label="Permitted Portfolio Summary">
          <div className="row-between">
            <div className="row-wrap">
              <h3 style={{ margin: 0, fontSize: 16 }}>Permitted Portfolio Summary (Read-Only)</h3>
              {summaryProjection && (
                <Badge tone={statusTone(summaryProjection.linkStatus)}>
                  {summaryProjection.linkStatus}
                </Badge>
              )}
              {summaryProjection?.stale && <Badge tone="warn">Stale</Badge>}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={summaryLoading}
              onClick={() => void loadSummary()}
            >
              {summaryLoading ? "Refreshing..." : "Refresh Summary"}
            </button>
          </div>

          {summaryError && (
            <StatusNotice
              tone="warn"
              message={`Portfolio summary unavailable (${summaryError}). Manual CRM workflows remain fully usable.`}
            />
          )}

          {summaryProjection &&
            (summaryProjection.stale ||
              summaryProjection.linkStatus === "STALE" ||
              summaryProjection.linkStatus === "ERROR") && (
              <div className="banner banner-warn" role="status">
                <span>
                  Stale summary warning: AssetArray data may not reflect the latest valuation or events.
                  {summaryProjection.lastError ? ` (${summaryProjection.lastError})` : ""}
                </span>
              </div>
            )}

          {summaryProjection && (!summaryProjection.available || !summaryProjection.summary) && (
            <StatusNotice
              tone="warn"
              message={`Summary projection is currently unavailable${
                summaryProjection.lastError ? `: ${summaryProjection.lastError}` : "."
              } Recorded values are not estimated or fabricated.`}
            />
          )}

          {summaryProjection?.available && summaryProjection.summary && (
            <div className="stack-sm">
              <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                {summaryProjection.summary.portfolioName || summaryProjection.summary.portfolioId} ·
                Currency: {summaryProjection.summary.currency || "—"} · As-Of:{" "}
                {formatDateTimeIst(summaryProjection.summary.asOf)} · Last Synced:{" "}
                {formatDateTimeIst(summaryProjection.lastSyncedAt)}
                {summaryProjection.summary.dataQuality
                  ? ` · Data Quality: ${summaryProjection.summary.dataQuality}`
                  : ""}
                {summaryProjection.summary.dataPrivacyMode
                  ? ` · Privacy: ${summaryProjection.summary.dataPrivacyMode}`
                  : ""}
              </div>

              <div className="grid-metrics">
                <div className="metric-card">
                  <span className="metric-label">Recorded Values</span>
                  <span className="metric-value tabular-nums" style={{ fontSize: 18 }}>
                    {recordedValueFormatted ?? "Unavailable (unvalued)"}
                  </span>
                </div>
                <div className="metric-card">
                  <span className="metric-label">Cash Balance (Separate)</span>
                  <span className="metric-value tabular-nums" style={{ fontSize: 18 }}>
                    {cashBalanceFormatted ?? "Unavailable"}
                  </span>
                </div>
                <div className="metric-card">
                  <span className="metric-label">Holdings</span>
                  <span className="metric-value tabular-nums" style={{ fontSize: 18 }}>
                    {summaryProjection.summary.holdingsCount}
                  </span>
                </div>
                <div className="metric-card">
                  <span className="metric-label">Valued / Unknown</span>
                  <span className="metric-value tabular-nums" style={{ fontSize: 18 }}>
                    {summaryProjection.summary.knownValuedCount} /{" "}
                    {summaryProjection.summary.unknownValuedCount}
                  </span>
                </div>
              </div>

              {(summaryProjection.summary.unknownValuedCount > 0 ||
                summaryProjection.summary.totalRecordedValue === null) && (
                <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
                  Holdings with unknown valuations are reported separately and never fabricated or summed as zero.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Link Candidate Discovery & Authorization */}
      <section className="card stack-md">
        <div className="row-between">
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>
              {activeLinks.length > 0 ? "Link Another AssetArray Portfolio" : "Authorize & Link AssetArray Portfolio"}
            </h3>
            <p className="page-subtitle">
              Discover matching AssetArray portfolios, review authorized scopes, and record client consent.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={candidatesLoading}
            onClick={() => void handleLoadCandidates()}
          >
            {candidatesLoading ? "Loading Candidates..." : "Load AssetArray Candidates"}
          </button>
        </div>

        {candidatesError && (
          <StatusNotice
            tone="warn"
            message={`AssetArray candidate lookup unavailable (${candidatesError}). Manual CRM workflows (Manual Financial Dates, Tasks, Interactions) remain 100% usable.`}
          />
        )}

        {candidatesLoaded && !candidatesError && candidates.length === 0 && (
          <EmptyState
            title="No AssetArray portfolio candidates found"
            description="No matching portfolios were returned for this client. You can continue tracking manual dates and tasks in Client Desk."
          />
        )}

        {candidates.length > 0 && (
          <form className="stack-md" onSubmit={handleAuthorizeAndLink}>
            <div className="stack-sm">
              <span className="field-label">Select Candidate Portfolio *</span>
              {candidates.map((cand) => {
                const isSelected = selectedPortfolioId === cand.portfolioId;
                return (
                  <label
                    key={`${cand.wealthClientId}:${cand.portfolioId}`}
                    className="task-row"
                    style={{
                      cursor: cand.alreadyLinked ? "not-allowed" : "pointer",
                      borderColor: isSelected ? "var(--brand-primary)" : undefined,
                      background: isSelected ? "var(--brand-soft)" : undefined,
                    }}
                  >
                    <div className="row-between">
                      <div className="row-wrap">
                        <input
                          type="radio"
                          name="portfolio-candidate"
                          value={cand.portfolioId}
                          checked={isSelected}
                          disabled={Boolean(cand.alreadyLinked)}
                          onChange={() => setSelectedPortfolioId(cand.portfolioId)}
                        />
                        <strong>{cand.portfolioName}</strong>
                        <Badge>{cand.currency || "—"}</Badge>
                        {cand.alreadyLinked && <Badge tone="info">Already Linked</Badge>}
                      </div>
                      <span className="tabular-nums" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {cand.holdingsCount} holdings
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                      Client: {cand.clientName} ({cand.wealthClientId}) · Portfolio ID: {cand.portfolioId} ·
                      Fixed-income terms: {cand.hasFixedIncomeTerms ? "Yes" : "No"} · Privacy:{" "}
                      {cand.dataPrivacyMode}
                      {cand.asOf ? ` · As-Of: ${formatDateTimeIst(cand.asOf)}` : ""}
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="stack-sm">
              <span className="field-label">Authorized Scopes *</span>
              <div className="stack-sm">
                {ALL_SCOPES.map((item) => (
                  <label key={item.scope} className="row-wrap" style={{ minHeight: 36 }}>
                    <input
                      type="checkbox"
                      checked={scopes.includes(item.scope)}
                      onChange={(e) =>
                        setScopes((prev) =>
                          e.target.checked
                            ? [...prev, item.scope]
                            : prev.filter((s) => s !== item.scope)
                        )
                      }
                    />
                    <strong>{item.label}</strong>
                    <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{item.hint}</span>
                  </label>
                ))}
              </div>
            </div>

            <label className="field">
              <span className="field-label">Client Consent Reference *</span>
              <input
                className="input"
                value={consentRef}
                onChange={(e) => setConsentRef(e.target.value)}
                placeholder="e.g., CONSENT-2026-12-11-EMAIL"
                required
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={submittingLink || !selectedPortfolioId}
              style={{ alignSelf: "flex-start" }}
            >
              {submittingLink ? "Linking..." : "Authorize & Link Portfolio"}
            </button>
          </form>
        )}
      </section>

      {/* Revoke Confirmation Modal */}
      <Modal
        open={Boolean(revokeTarget)}
        title="Revoke Portfolio Link"
        onClose={() => {
          if (!revoking) setRevokeTarget(null);
        }}
      >
        {revokeTarget && (
          <form className="stack-md" onSubmit={handleConfirmRevoke}>
            <p style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
              Revoking link to portfolio <strong>{revokeTarget.portfolioId}</strong> (version{" "}
              {revokeTarget.version}) stops future AssetArray event syncs and cancels pending{" "}
              <code>ASSETARRAY_LINKED</code> reminders. Completed tasks and manual records are preserved.
            </p>
            <label className="field">
              <span className="field-label">Revocation Reason (optional)</span>
              <input
                className="input"
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="e.g., Client withdrew portfolio sharing consent"
              />
            </label>
            <div className="row-between">
              <button
                type="button"
                className="btn"
                disabled={revoking}
                onClick={() => setRevokeTarget(null)}
              >
                Keep Link
              </button>
              <button type="submit" className="btn btn-danger" disabled={revoking}>
                {revoking ? "Revoking..." : "Confirm Revoke"}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
