import React, { useCallback, useEffect, useState } from "react";
import {
  createOpportunity,
  listClients,
  listOpportunities,
  transitionOpportunity,
} from "../../api/endpoints";
import type { CrmClient, CrmOpportunity, OpportunityStage } from "../../api/types";
import { Badge, EmptyState, ErrorBanner, LoadingPanel, Modal } from "../../components/ui";
import { formatInrDecimal } from "../../utils/date";

const OPP_STAGES: OpportunityStage[] = [
  "DISCOVERY",
  "DETAILS_SHARED",
  "IN_REVIEW",
  "WON",
  "LOST",
  "DEFERRED",
];

export function OpportunitiesScreen({
  onOpenClient,
  onNotify,
}: {
  onOpenClient: (clientId: string) => void;
  onNotify: (msg: string) => void;
}) {
  const [items, setItems] = useState<CrmOpportunity[]>([]);
  const [clients, setClients] = useState<CrmClient[]>([]);
  const [stageFilter, setStageFilter] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [selectedClientId, setSelectedClientId] = useState("");
  const [category, setCategory] = useState("Bonds");
  const [description, setDescription] = useState("");
  const [indicatedAmount, setIndicatedAmount] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");

  const [transitionTarget, setTransitionTarget] = useState<{
    opp: CrmOpportunity;
    nextStage: OpportunityStage;
  } | null>(null);
  const [outcomeReason, setOutcomeReason] = useState("");
  const [nextFollowUpDate, setNextFollowUpDate] = useState("");

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [oppRes, clientsRes] = await Promise.all([
        listOpportunities({ stage: stageFilter || undefined }),
        listClients({ limit: 100 }),
      ]);
      setItems(oppRes.items);
      setClients(clientsRes.items);
      if (!selectedClientId && clientsRes.items[0]) {
        setSelectedClientId(clientsRes.items[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load opportunities.");
    } finally {
      setLoading(false);
    }
  }, [stageFilter, selectedClientId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedClientId || !category.trim()) return;
    try {
      await createOpportunity(selectedClientId, {
        productCategory: category.trim(),
        description: description.trim() || undefined,
        indicatedAmount: indicatedAmount.trim() || undefined,
        currency: "INR",
        followUpDate: followUpDate || undefined,
      });
      setCreateOpen(false);
      setDescription("");
      setIndicatedAmount("");
      setFollowUpDate("");
      onNotify("Opportunity created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create opportunity.");
    }
  }

  async function handleTransition(e: React.FormEvent) {
    e.preventDefault();
    if (!transitionTarget) return;
    try {
      await transitionOpportunity(transitionTarget.opp.id, {
        expectedVersion: transitionTarget.opp.version,
        stage: transitionTarget.nextStage,
        outcomeReason: outcomeReason.trim() || undefined,
        nextFollowUpDate: nextFollowUpDate || undefined,
      });
      setTransitionTarget(null);
      setOutcomeReason("");
      setNextFollowUpDate("");
      onNotify(`Opportunity moved to ${transitionTarget.nextStage}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Stage update failed.");
    }
  }

  if (loading && items.length === 0) {
    return <LoadingPanel label="Loading opportunities..." />;
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Opportunities</h1>
          <p className="page-subtitle">
            Track product discussions and indicative INR amounts separately from portfolio valuations
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={clients.length === 0}
          onClick={() => setCreateOpen(true)}
        >
          + New Opportunity
        </button>
      </div>

      <div className="row-wrap">
        <button
          type="button"
          className={`btn btn-sm ${stageFilter === "" ? "btn-primary" : ""}`}
          onClick={() => setStageFilter("")}
        >
          All Stages
        </button>
        {OPP_STAGES.map((st) => (
          <button
            key={st}
            type="button"
            className={`btn btn-sm ${stageFilter === st ? "btn-primary" : ""}`}
            onClick={() => setStageFilter(st)}
          >
            {st.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {items.length === 0 ? (
        <EmptyState
          title="No opportunities recorded"
          description="Add product interest discussions for clients to track progress and follow-ups."
        />
      ) : (
        <div className="stack-sm">
          {items.map((opp) => (
            <article key={opp.id} className="card row-between">
              <div className="stack-sm">
                <div className="row-wrap">
                  <strong>{opp.productCategory}</strong>
                  <Badge
                    tone={
                      opp.stage === "WON"
                        ? "success"
                        : opp.stage === "LOST"
                        ? "danger"
                        : "info"
                    }
                  >
                    {opp.stage}
                  </Badge>
                  {opp.indicatedAmount && (
                    <span className="tabular-nums" style={{ fontWeight: 600 }}>
                      {formatInrDecimal(opp.indicatedAmount)} (indicative)
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                  Client:{" "}
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ padding: "2px 8px", minHeight: 32 }}
                    onClick={() => onOpenClient(opp.clientId)}
                  >
                    {opp.clientDisplayName || opp.clientId}
                  </button>
                  {opp.description ? ` · ${opp.description}` : ""}
                </div>
              </div>
              <select
                className="select"
                style={{ width: 170 }}
                aria-label={`Stage for ${opp.productCategory}`}
                value={opp.stage}
                onChange={(e) =>
                  setTransitionTarget({
                    opp,
                    nextStage: e.target.value as OpportunityStage,
                  })
                }
              >
                {OPP_STAGES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </article>
          ))}
        </div>
      )}

      <Modal open={createOpen} title="New Opportunity" onClose={() => setCreateOpen(false)}>
        <form className="stack-md" onSubmit={handleCreate}>
          <label className="field">
            <span className="field-label">Client *</span>
            <select
              className="select"
              value={selectedClientId}
              onChange={(e) => setSelectedClientId(e.target.value)}
              required
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName}
                </option>
              ))}
            </select>
          </label>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Product Category *</span>
              <input
                className="input"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Indicated Amount (INR decimal)</span>
              <input
                className="input"
                inputMode="decimal"
                value={indicatedAmount}
                onChange={(e) => setIndicatedAmount(e.target.value)}
                placeholder="250000.00"
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">Notes / Discussion Context</span>
            <textarea
              className="textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Optional Follow-up Date (IST)</span>
            <input
              type="date"
              className="input"
              value={followUpDate}
              onChange={(e) => setFollowUpDate(e.target.value)}
            />
          </label>
          <div className="row-between">
            <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save Opportunity
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(transitionTarget)}
        title="Update Opportunity Stage"
        onClose={() => setTransitionTarget(null)}
      >
        {transitionTarget && (
          <form className="stack-md" onSubmit={handleTransition}>
            <p style={{ margin: 0 }}>
              Transition <strong>{transitionTarget.opp.productCategory}</strong> to{" "}
              <strong>{transitionTarget.nextStage}</strong>.
            </p>
            <label className="field">
              <span className="field-label">Outcome / Reason</span>
              <input
                className="input"
                value={outcomeReason}
                onChange={(e) => setOutcomeReason(e.target.value)}
                placeholder="Notes or closing disposition"
                required={
                  transitionTarget.nextStage === "LOST" ||
                  transitionTarget.nextStage === "DEFERRED"
                }
              />
            </label>
            <label className="field">
              <span className="field-label">Optional Next Follow-up Date</span>
              <input
                type="date"
                className="input"
                value={nextFollowUpDate}
                onChange={(e) => setNextFollowUpDate(e.target.value)}
              />
            </label>
            <div className="row-between">
              <button type="button" className="btn" onClick={() => setTransitionTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Update Stage
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
