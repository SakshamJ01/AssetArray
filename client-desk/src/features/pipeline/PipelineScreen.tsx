import React, { useCallback, useEffect, useState } from "react";
import {
  listOnboardingBoard,
  transitionOnboardingStage,
  updateOnboardingStep,
} from "../../api/endpoints";
import type { OnboardingCase, OnboardingStage, OnboardingStepStatus } from "../../api/types";
import { Badge, EmptyState, ErrorBanner, LoadingPanel, Modal } from "../../components/ui";

const STAGES: OnboardingStage[] = [
  "LEAD",
  "INTERESTED",
  "DOCS_PENDING",
  "SUBMITTED",
  "ACTIVE",
  "REJECTED",
];

export function PipelineScreen({
  onOpenClient,
  onNotify,
}: {
  onOpenClient: (clientId: string) => void;
  onNotify: (msg: string) => void;
}) {
  const [cases, setCases] = useState<OnboardingCase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stageTarget, setStageTarget] = useState<{
    item: OnboardingCase;
    nextStage: OnboardingStage;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [kycStatus, setKycStatus] = useState("");

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await listOnboardingBoard();
      setCases(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load onboarding pipeline.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleStepChange(
    item: OnboardingCase,
    stepKey: string,
    status: OnboardingStepStatus
  ) {
    try {
      await updateOnboardingStep(item.id, stepKey, {
        expectedVersion: item.version,
        status,
      });
      onNotify(`Step updated to ${status}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Step update failed.");
    }
  }

  async function submitTransition(e: React.FormEvent) {
    e.preventDefault();
    if (!stageTarget) return;
    try {
      await transitionOnboardingStage(stageTarget.item.id, {
        expectedVersion: stageTarget.item.version,
        stage: stageTarget.nextStage,
        kycAdminStatus: kycStatus.trim() || undefined,
        reason: reason.trim() || undefined,
      });
      onNotify(`Moved onboarding case to ${stageTarget.nextStage}`);
      setStageTarget(null);
      setReason("");
      setKycStatus("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Stage transition failed.");
    }
  }

  if (loading && cases.length === 0) {
    return <LoadingPanel label="Loading onboarding pipeline..." />;
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Onboarding Pipeline</h1>
          <p className="page-subtitle">Track client onboarding stages, mandatory steps, and KYC admin status</p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {cases.length === 0 ? (
        <EmptyState
          title="No onboarding cases"
          description="Open any client profile and start an onboarding checklist to track progress here."
        />
      ) : (
        <div className="stack-lg">
          {STAGES.map((stage) => {
            const stageCases = cases.filter((c) => c.stage === stage);
            return (
              <section key={stage} className="card stack-sm" aria-label={`Stage ${stage}`}>
                <div className="row-between">
                  <h2 style={{ margin: 0, fontSize: 16 }}>{stage.replace(/_/g, " ")}</h2>
                  <Badge>{stageCases.length}</Badge>
                </div>
                {stageCases.length === 0 ? (
                  <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                    No cases in this stage.
                  </p>
                ) : (
                  stageCases.map((oc) => (
                    <div
                      key={oc.id}
                      className="stack-sm"
                      style={{
                        borderTop: "1px solid var(--border-subtle)",
                        paddingTop: 10,
                      }}
                    >
                      <div className="row-between">
                        <div className="row-wrap">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onOpenClient(oc.clientId)}
                          >
                            {oc.clientDisplayName || oc.clientId}
                          </button>
                          <Badge tone="info">{oc.kycAdminStatus || "KYC Pending"}</Badge>
                        </div>
                        <select
                          className="select"
                          style={{ width: 170 }}
                          aria-label={`Move stage for ${oc.clientDisplayName || oc.id}`}
                          value={oc.stage}
                          onChange={(e) => {
                            setStageTarget({
                              item: oc,
                              nextStage: e.target.value as OnboardingStage,
                            });
                            setKycStatus(oc.kycAdminStatus || "");
                            setReason("");
                          }}
                        >
                          {STAGES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="stack-sm">
                        {oc.steps.map((step) => (
                          <div key={step.key} className="row-between">
                            <span style={{ fontSize: 14 }}>
                              {step.label}
                              {step.mandatory ? " *" : ""}
                            </span>
                            <select
                              className="select"
                              style={{ width: 160 }}
                              aria-label={`${step.label} status`}
                              value={step.status}
                              onChange={(e) =>
                                void handleStepChange(
                                  oc,
                                  step.key,
                                  e.target.value as OnboardingStepStatus
                                )
                              }
                            >
                              <option value="PENDING">Pending</option>
                              <option value="IN_PROGRESS">In Progress</option>
                              <option value="COMPLETED">Completed</option>
                              <option value="WAIVED">Waived</option>
                              <option value="REJECTED">Rejected</option>
                            </select>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </section>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(stageTarget)}
        title="Confirm Onboarding Stage Change"
        onClose={() => setStageTarget(null)}
      >
        {stageTarget && (
          <form className="stack-md" onSubmit={submitTransition}>
            <p style={{ margin: 0 }}>
              Move <strong>{stageTarget.item.clientDisplayName || stageTarget.item.clientId}</strong>{" "}
              from <strong>{stageTarget.item.stage}</strong> to{" "}
              <strong>{stageTarget.nextStage}</strong>.
            </p>
            <label className="field">
              <span className="field-label">KYC Administrative Status</span>
              <input
                className="input"
                value={kycStatus}
                onChange={(e) => setKycStatus(e.target.value)}
                placeholder="e.g., Verified via KRA / Docs pending"
              />
            </label>
            <label className="field">
              <span className="field-label">Reason / Note</span>
              <input
                className="input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason for stage change"
                required={stageTarget.nextStage === "REJECTED"}
              />
            </label>
            <div className="row-between">
              <button type="button" className="btn" onClick={() => setStageTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Confirm Transition
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
