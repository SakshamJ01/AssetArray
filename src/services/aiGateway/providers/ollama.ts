/**
 * Institutional Ollama Local AI Provider
 * Zero-cost, zero-PII local inference for desktop/local development.
 * Connects via backend streaming proxy or direct local Ollama daemon (localhost:11434)
 * strictly on loopback / native runtimes (disabled on non-loopback browser origins).
 */

import { AiProvider, AiStreamCallbacks, AiTaskType, ProviderStatus, StreamContextPayload } from "../types";
import { buildTaskPrompt } from "../schemas";
import { fetchBackendStream } from "./backendStream";

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1"
  );
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export class OllamaProvider implements AiProvider {
  readonly id = "ollama";
  readonly name = "Ollama Local (llama3.2 / mistral)";
  private backendUrl: string;
  private localBaseUrl: string;
  private defaultModel: string;
  private backendConfigured: boolean | null = null;
  private localReachable: boolean | null = null;

  constructor(backendUrl?: string, localBaseUrl?: string, defaultModel?: string) {
    const env = typeof process !== "undefined" ? process.env : undefined;
    this.backendUrl =
      backendUrl !== undefined
        ? backendUrl
        : (env && env.EXPO_PUBLIC_API_URL) || "https://assetarray.onrender.com";
    this.localBaseUrl =
      localBaseUrl !== undefined
        ? localBaseUrl
        : (env && (env.OLLAMA_BASE_URL || env.EXPO_PUBLIC_OLLAMA_URL)) || "http://localhost:11434";
    this.defaultModel =
      defaultModel ||
      (env && (env.OLLAMA_MODEL || env.EXPO_PUBLIC_OLLAMA_MODEL)) ||
      "llama3.2";
  }

  public canUseDirectLocal(): boolean {
    if (!this.localBaseUrl || !isLoopbackUrl(this.localBaseUrl)) {
      return false;
    }
    if (typeof window !== "undefined" && window.location) {
      const hostname = typeof window.location.hostname === "string" ? window.location.hostname : "";
      if (hostname && !isLoopbackHost(hostname)) {
        return false;
      }
      if (window.location.protocol === "https:" && (!hostname || !isLoopbackHost(hostname))) {
        return false;
      }
    }
    return true;
  }

  public setBackendConfigured(configured: boolean | null): void {
    this.backendConfigured = configured;
  }

  public async probeAvailability(timeoutMs = 1500): Promise<ProviderStatus> {
    if (!this.canUseDirectLocal()) {
      this.localReachable = false;
      return this.getStatus();
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.localBaseUrl}/api/tags`, {
        method: "GET",
        signal: controller.signal,
      });
      this.localReachable = res.ok;
    } catch {
      this.localReachable = false;
    } finally {
      clearTimeout(timer);
    }
    return this.getStatus();
  }

  public getStatus(): ProviderStatus {
    if (this.backendConfigured === true) {
      return "AVAILABLE";
    }
    if (!this.canUseDirectLocal()) {
      return "NOT_CONFIGURED";
    }
    if (this.localReachable === false) {
      return "NOT_CONFIGURED";
    }
    if (this.localReachable === true) {
      return "AVAILABLE";
    }
    if (typeof window !== "undefined" && Boolean(window.location)) {
      return "CONFIGURED";
    }
    if (this.backendUrl || this.canUseDirectLocal()) {
      return "AVAILABLE";
    }
    return "NOT_CONFIGURED";
  }

  public isConfigured(): boolean {
    const status = this.getStatus();
    return status === "AVAILABLE" || status === "CONFIGURED";
  }

  private resolvedModel?: string;

  public async getActiveModel(): Promise<string> {
    if (this.resolvedModel) return this.resolvedModel;
    const env = typeof process !== "undefined" ? process.env : undefined;
    const envModel = env ? env.OLLAMA_MODEL || env.EXPO_PUBLIC_OLLAMA_MODEL : undefined;
    if (envModel) {
      this.resolvedModel = envModel;
      return envModel;
    }
    if (!this.canUseDirectLocal()) {
      this.resolvedModel = this.defaultModel;
      return this.resolvedModel;
    }
    try {
      const res = await fetch(`${this.localBaseUrl}/api/tags`);
      if (res.ok) {
        this.localReachable = true;
        const data = (await res.json()) as { models?: Array<{ name: string; model?: string }> };
        if (data?.models && data.models.length > 0) {
          const match = data.models.find(
            (m) => m.name === this.defaultModel || m.model === this.defaultModel
          );
          this.resolvedModel = match ? this.defaultModel : data.models[0].name;
          return this.resolvedModel;
        }
      } else {
        this.localReachable = false;
      }
    } catch {
      this.localReachable = false;
    }
    this.resolvedModel = this.defaultModel;
    return this.resolvedModel;
  }

  public async streamResponse(
    query: string,
    taskType: AiTaskType,
    context: StreamContextPayload | undefined,
    callbacks: AiStreamCallbacks,
    options?: { timeoutMs?: number; signal?: AbortSignal; accessToken?: string | null; endpoint?: string; onUnauthorized?: () => Promise<string | null> }
  ): Promise<void> {
    const activeModel = await this.getActiveModel();
    const timeout = options?.timeoutMs || 20000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    callbacks.onStateChange?.("CONNECTING", `Connecting to Ollama model (${activeModel})...`);

    const prompt = buildTaskPrompt(query, taskType, context);
    const startTime = Date.now();
    let proxyError: Error | null = null;

    // 1. First attempt through backend proxy
    try {
      callbacks.onStateChange?.("STREAMING", `Streaming from Ollama (${activeModel})...`);
      const response = await fetchBackendStream({
        backendUrl: this.backendUrl,
        accessToken: options?.accessToken,
        endpoint: options?.endpoint,
        onUnauthorized: options?.onUnauthorized,
        signal: options?.signal || controller.signal,
        body: {
          provider: "ollama",
          model: activeModel,
          query,
          taskType,
          portfolioContext: {
            totalAum: context?.totalAum,
            healthScore: context?.healthScore,
            criticalAlertsCount: context?.criticalAlertsCount,
            taxLossAvailable: context?.taxLossAvailable,
            topHoldings: context?.topHoldings,
          },
          clientContext: {
            riskProfile: context?.riskProfile,
          },
        },
      });

      if (response.ok && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith("data:")) {
              const jsonStr = trimmed.replace(/^data:\s*/, "");
              try {
                const parsed = JSON.parse(jsonStr);
                if (parsed.error && parsed.notConfigured) {
                  throw new Error(parsed.error);
                }
                if (parsed.token) {
                  callbacks.onToken(parsed.token);
                }
                if (parsed.done) {
                  clearTimeout(timer);
                  callbacks.onStateChange?.("COMPLETED");
                  callbacks.onComplete?.({
                    provider: this.id,
                    model: activeModel,
                    durationMs: Date.now() - startTime,
                    groundedAt: new Date().toISOString(),
                    taskType,
                  });
                  return;
                }
              } catch (parseErr: any) {
                if (parseErr.message && !parseErr.message.includes("JSON")) {
                  throw parseErr;
                }
              }
            }
          }
        }

        clearTimeout(timer);
        callbacks.onStateChange?.("COMPLETED");
        callbacks.onComplete?.({
          provider: this.id,
          model: activeModel,
          durationMs: Date.now() - startTime,
          groundedAt: new Date().toISOString(),
          taskType,
        });
        return;
      }
      proxyError = new Error(`Backend Ollama proxy returned HTTP ${response.status}`);
    } catch (err: any) {
      proxyError = err instanceof Error ? err : new Error(String(err || "Backend Ollama proxy failed"));
    }

    // 2. Direct local daemon fallback ONLY on loopback / native runtimes
    if (!this.canUseDirectLocal()) {
      clearTimeout(timer);
      const err =
        proxyError ||
        new Error("Direct local Ollama daemon fallback is disabled on non-loopback browser origins.");
      callbacks.onStateChange?.("FAILED", err.message);
      callbacks.onError?.(err);
      throw err;
    }

    try {
      const localRes = await fetch(`${this.localBaseUrl}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: activeModel,
          prompt,
          stream: true,
        }),
        signal: options?.signal || controller.signal,
      });

      if (!localRes.ok || !localRes.body) {
        this.localReachable = false;
        throw new Error(`Local Ollama daemon returned HTTP ${localRes.status}`);
      }
      this.localReachable = true;

      const reader = localRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed.response) {
              callbacks.onToken(parsed.response);
            }
            if (parsed.done) {
              clearTimeout(timer);
              callbacks.onStateChange?.("COMPLETED");
              callbacks.onComplete?.({
                provider: this.id,
                model: activeModel,
                durationMs: Date.now() - startTime,
                groundedAt: new Date().toISOString(),
                taskType,
              });
              return;
            }
          } catch {}
        }
      }

      clearTimeout(timer);
      callbacks.onStateChange?.("COMPLETED");
      callbacks.onComplete?.({
        provider: this.id,
        model: activeModel,
        durationMs: Date.now() - startTime,
        groundedAt: new Date().toISOString(),
        taskType,
      });
    } catch (directErr: any) {
      this.localReachable = false;
      clearTimeout(timer);
      callbacks.onStateChange?.("FAILED", `Ollama local inference failed: ${directErr.message}`);
      callbacks.onError?.(directErr);
      throw directErr;
    }
  }
}
