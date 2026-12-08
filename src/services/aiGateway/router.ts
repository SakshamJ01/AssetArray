/**
 * Institutional AI Gateway Router
 * Task-based model routing, fallback escalation, observable decisions,
 * timeout enforcement, prompt injection defense, and numerical claim grounding.
 */

import { TAX_AVAILABILITY, isTaxAnalysis } from "../../../backend/tax/availability";
import { CLOUD_TASKS, selectPublicQuery } from "../../../backend/aiPublicQuery";
import { AiProvider, AiStreamCallbacks, AiTaskType, ProviderStatus, PublicAiProvider, StreamContextPayload } from "./types";
import { GeminiProvider } from "./providers/gemini";
import { OllamaProvider } from "./providers/ollama";
import { OpenAIProvider } from "./providers/openai";
import { AnthropicProvider } from "./providers/anthropic";
import { OpenRouterProvider } from "./providers/openrouter";
import { generateDeterministicSummary } from "./fallback";
import { aiTelemetry } from "./telemetry";
import {
  isAutomatedTestEnvironment,
  TEST_ENVIRONMENT_PROVIDER_TIMEOUT_MS,
} from "./runtime";
import { extractNumericClaims, validateClaimsAgainstContext, sanitizeUntrustedInput, GroundingValidationReport } from "./grounding";

export interface RoutingDecision {
  taskType: AiTaskType;
  selectedProvider: string;
  candidateOrder: string[];
  reason: string;
  timestamp: string;
}

const TASK_TIMEOUT_POLICY: Record<AiTaskType, number> = {
  FAST_SUMMARY: 8000,
  ADVISOR_BRIEF: 15000,
  PORTFOLIO_EXPLANATION: 15000,
  TAX_EXPLANATION: 15000,
  CLIENT_INSIGHT: 12000,
  GOAL_EXPLANATION: 12000,
  DOCUMENT_EXTRACTION: 20000,
  DEEP_RESEARCH: 30000,
};

export class AiRouter {
  private providers: Map<string, AiProvider> = new Map();
  private lastRoutingDecision: RoutingDecision | null = null;

  constructor() {
    // Free-first priority: OpenRouter Free Models -> Gemini Free Cloud API -> Ollama Local -> Optional Paid
    this.registerProvider(new OpenRouterProvider());
    this.registerProvider(new GeminiProvider());
    this.registerProvider(new OllamaProvider());
    this.registerProvider(new OpenAIProvider());
    this.registerProvider(new AnthropicProvider());
  }

  public registerProvider(provider: AiProvider): void {
    this.providers.set(provider.id, provider);
  }

  public getProvider(id: string): AiProvider | undefined {
    return this.providers.get(id);
  }

  public getAllProviders(): AiProvider[] {
    return Array.from(this.providers.values());
  }

  public getProviderStatuses(): Record<string, { name: string; status: ProviderStatus; isConfigured: boolean }> {
    const result: Record<string, { name: string; status: ProviderStatus; isConfigured: boolean }> = {};
    for (const [id, provider] of this.providers.entries()) {
      result[id] = {
        name: provider.name,
        status: provider.getStatus(),
        isConfigured: provider.isConfigured(),
      };
    }
    return result;
  }

  public getLastRoutingDecision(): RoutingDecision | null {
    return this.lastRoutingDecision;
  }

  public routeTask(taskType: AiTaskType): {
    taskType: AiTaskType;
    candidates: string[];
    fallbackStrategy: string;
  } {
    const chain = this.resolveProviderChain(taskType);
    return {
      taskType,
      candidates: chain.map((p) => p.id),
      fallbackStrategy: "DETERMINISTIC_SUMMARY",
    };
  }

  /**
   * Determine optimal provider order based on Free-First policy:
   * 1. Free Cloud (Gemini Free API)
   * 2. Local Free (Ollama Local Daemon)
   * 3. Optional Paid (OpenAI / Anthropic only if explicitly supplied)
   */
  public resolveProviderChain(taskType: AiTaskType): AiProvider[] {
    let order: string[] = [];

    switch (taskType) {
      case "FAST_SUMMARY":
      case "ADVISOR_BRIEF":
      case "CLIENT_INSIGHT":
      case "GOAL_EXPLANATION":
      case "TAX_EXPLANATION":
      case "PORTFOLIO_EXPLANATION":
      case "DOCUMENT_EXTRACTION":
      case "DEEP_RESEARCH":
      default:
        // Free-first hierarchy: OpenRouter Free Tier -> Gemini Free Cloud -> Ollama Local Free -> Optional Paid
        order = ["openrouter", "gemini", "ollama", "openai", "anthropic"];
        break;
    }

    const available: AiProvider[] = [];
    for (const id of order) {
      const p = this.providers.get(id);
      if (p && p.isConfigured()) {
        available.push(p);
      }
    }

    // If none are configured, return all registered in order so fallback chain can attempt or report status
    return available.length > 0
      ? available
      : order.map((id) => this.providers.get(id)!).filter(Boolean);
  }

  /**
   * Execute task across provider chain with automatic timeout fallback
   * and final escalation to local deterministic summary (never fabricated numbers).
   */
  public async executeStream(
    query: string,
    taskType: AiTaskType,
    context: StreamContextPayload | undefined,
    callbacks: AiStreamCallbacks,
    options?: {
      accessToken?: string | null;
      endpoint?: string;
      onUnauthorized?: () => Promise<string | null>;
      publicProvider?: PublicAiProvider;
    }
  ): Promise<void> {
    if (isTaxAnalysis(taskType, query)) {
      callbacks.onStateChange?.("UNAVAILABLE", TAX_AVAILABILITY.message);
      callbacks.onError?.(new Error(TAX_AVAILABILITY.message));
      return;
    }
    const publicProvider = options?.publicProvider;
    const selected = publicProvider ? this.providers.get(publicProvider) : undefined;
    let publicQuery: string | undefined;
    if (publicProvider) {
      try {
        if (!CLOUD_TASKS.has(taskType)) throw new Error("This task stays on the device.");
        publicQuery = selectPublicQuery(query, true);
      } catch (error) {
        callbacks.onStateChange?.("UNAVAILABLE");
        callbacks.onError?.(error as Error);
        return;
      }
    }
    const chain = selected ? [selected] : [];
    const activeContext = publicProvider ? undefined : context;
    const requestId = `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const startTime = Date.now();
    // In the automated test environment, collapse the timeout budget so a
    // mocked fetch resolves instantly and any accidental live network call
    // fails fast instead of stalling the suite. Production keeps the full
    // institutional timeout policy.
    const timeoutMs = isAutomatedTestEnvironment()
      ? TEST_ENVIRONMENT_PROVIDER_TIMEOUT_MS
      : TASK_TIMEOUT_POLICY[taskType] || 15000;

    // Prompt injection defense: sanitize untrusted input
    const { sanitizedText, injectionDetected } = sanitizeUntrustedInput(query);
    const effectiveQuery = publicQuery ?? (injectionDetected ? sanitizedText : query);

    this.lastRoutingDecision = {
      taskType,
      selectedProvider: chain[0]?.id || "none",
      candidateOrder: chain.map((p) => p.id),
      reason: `Task ${taskType} routed to ${chain[0]?.name || "deterministic fallback"} (timeout: ${timeoutMs}ms)`,
      timestamp: new Date().toISOString(),
    };

    let attempt = 0;
    let success = false;
    let accumulatedText = "";

    for (const provider of chain) {
      attempt++;
      if (!provider.isConfigured()) {
        continue;
      }

      try {
        callbacks.onStateChange?.(
          attempt === 1 ? "CONNECTING" : "RETRYING",
          `Routing to ${provider.name}...`
        );

        accumulatedText = "";

        await provider.streamResponse(effectiveQuery, taskType, activeContext, {
          onStateChange: (state, message) => {
            // Suppress intermediate provider FAILED status from poisoning the UI when
            // other fallback providers remain in the candidate chain
            if (state === "FAILED" && attempt < chain.length) {
              return;
            }
            callbacks.onStateChange?.(state, message);
          },
          onToken: (token) => {
            accumulatedText += token;
            callbacks.onToken(token);
          },
          onComplete: (meta) => {
            // Numerical claim grounding check
            const claims = extractNumericClaims(accumulatedText);
            const groundingReport = validateClaimsAgainstContext(claims, activeContext);

            aiTelemetry.log({
              requestId,
              provider: provider.id,
              model: meta.model,
              taskType,
              durationMs: meta.durationMs,
              status: "SUCCESS",
              fallbackUsed: attempt > 1,
              estimatedCost: 0.0005,
              timestamp: new Date().toISOString(),
            });

            callbacks.onComplete?.({
              ...meta,
              groundingReport,
            } as any);
          },
          onError: (err) => {
            // Log provider failure internally; do NOT prematurely trigger global onError
            // while fallback loop is still active
            console.warn(`[AiRouter] Candidate provider ${provider.id} error:`, err?.message);
          },
        }, {
          timeoutMs,
          accessToken: options?.accessToken,
          endpoint: options?.endpoint,
          onUnauthorized: options?.onUnauthorized,
          publicResearchConfirmed: true,
        });

        success = true;
        break;
      } catch (err: any) {
        console.warn(`[AiRouter] Provider ${provider.id} failed or timed out:`, err.message);
        aiTelemetry.log({
          requestId,
          provider: provider.id,
          model: provider.id,
          taskType,
          durationMs: Date.now() - startTime,
          status: "FAILED",
          fallbackUsed: false,
          estimatedCost: 0,
          timestamp: new Date().toISOString(),
        });
      }
    }

    if (!success) {
      // Deterministic local summary (never fabricates financial data)
      // Standard: explicitly label rule-based deterministic summary
      if (publicProvider) {
        callbacks.onStateChange?.("UNAVAILABLE");
        callbacks.onError?.(new Error("The selected public research provider is unavailable."));
        return;
      }
      callbacks.onStateChange?.("UNAVAILABLE", "On-device rule-based summary");
      const fallbackText = generateDeterministicSummary(effectiveQuery, taskType, activeContext);
      
      const tokens = fallbackText.split(/(\s+)/);
      for (const token of tokens) {
        if (token) callbacks.onToken(token);
      }

      const claims = extractNumericClaims(fallbackText);
      const groundingReport = validateClaimsAgainstContext(claims, context);

      callbacks.onStateChange?.("COMPLETED");
      callbacks.onComplete?.({
        provider: "deterministic-local",
        model: "verified-rule-engine",
        durationMs: Date.now() - startTime,
        groundedAt: new Date().toISOString(),
        taskType,
        isFallback: true,
        fallbackLabel: "On-device rule-based summary",
        groundingReport,
      } as any);

      aiTelemetry.log({
        requestId,
        provider: "deterministic-local",
        model: "verified-rule-engine",
        taskType,
        durationMs: Date.now() - startTime,
        status: "FALLBACK",
        fallbackUsed: true,
        estimatedCost: 0,
        timestamp: new Date().toISOString(),
      });
    }
  }
}

export const aiRouter = new AiRouter();
