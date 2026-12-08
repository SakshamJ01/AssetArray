/**
 * Market Data Provider Abstraction & Multi-Feed Aggregator
 * Institutional-grade adapter supporting Alpha Vantage, Finnhub, Polygon (Massive),
 * and FinancialModelingPrep for live quotes, historical candles, and sector performance.
 */

import { LiveInstrument, realTimeMarket } from "../realTimeMarket";
import { simulationProvider } from "../simulation/simulationProvider";
import { AmfiNavProvider } from "./amfiNavProvider";
import type { createBackendMarketClient } from "../secureSync";
import { MarketDataProvider, HistoricalPricePoint, SectorPerformance } from "./types";
import { validateQuoteSchema } from "./quoteValidator";

export * from "./types";
export * from "./quoteValidator";
export { AmfiNavProvider };

/**
 * Finnhub Provider Implementation
 */
export class FinnhubProvider implements MarketDataProvider {
  readonly providerId = "finnhub";
  readonly providerName = "Finnhub Financial API";
  constructor(private readonly backend?: ReturnType<typeof createBackendMarketClient>) {}

  async isAvailable(): Promise<boolean> {
    return this.backend ? this.backend.status().catch(() => false) : false;
  }

  async getQuote(symbol: string): Promise<Partial<LiveInstrument> | null> {
    return this.backend ? this.backend.quote(symbol.toUpperCase().trim()).catch(() => null) : null;
  }

  async getSectorPerformance(): Promise<SectorPerformance[]> {
    return [];
  }

  async getHistoricalPrices(symbol: string, days = 30): Promise<HistoricalPricePoint[]> {
    return this.backend ? this.backend.history(symbol.toUpperCase().trim(), days).catch(() => []) : [];
  }
}

/**
 * Unified Market Data Orchestrator with Cache, Fallback & Sync to realTimeMarket
 */
export class UnifiedMarketProvider {
  private providers: MarketDataProvider[] = [];
  private cache: Map<string, { data: Partial<LiveInstrument>; expires: number }> = new Map();
  private sectorCache: { data: SectorPerformance[]; expires: number } | null = null;
  private readonly CACHE_TTL_MS = 15000; // 15 seconds

  constructor(backend?: ReturnType<typeof createBackendMarketClient>) {
    this.providers.push(new AmfiNavProvider());
    if (backend) this.providers.push(new FinnhubProvider(backend));
  }

  public registerProvider(provider: MarketDataProvider) {
    this.providers.unshift(provider); // prioritize newly registered providers
  }

  public async getQuote(symbol: string, forceDemo = false): Promise<Partial<LiveInstrument>> {
    const sym = symbol.toUpperCase().trim();
    if (forceDemo) return realTimeMarket.getInstrument(sym) ?? { symbol: sym };
    const cached = this.cache.get(sym);
    if (cached && cached.expires > Date.now()) {
      return cached.data;
    }

    // Try providers in order
    for (const p of this.providers) {
      if (await p.isAvailable()) {
        try {
          const quote = await p.getQuote(sym);
          if (quote && validateQuoteSchema(quote).isValid) {
            this.cache.set(sym, { data: quote, expires: Date.now() + this.CACHE_TTL_MS });
            return quote;
          }
        } catch {
          // fallback to next
        }
      }
    }

    // For unknown quote in live mode: explicitly unavailable (zero numerical fabrication).
    // Partial<LiveInstrument> keeps price optional — no `null as any` casts.
    const unavailableQuote: Partial<LiveInstrument> = {
      symbol: sym,
      lastUpdated: Date.now(),
    };
    return unavailableQuote;
  }

  public async getSectorPerformance(forceDemo?: boolean): Promise<SectorPerformance[]> {
    if (forceDemo === true) {
      return simulationProvider.getSectorPerformance();
    }
    if (this.sectorCache && this.sectorCache.expires > Date.now()) {
      return this.sectorCache.data;
    }

    for (const p of this.providers) {
      if (await p.isAvailable()) {
        try {
          const sectors = await p.getSectorPerformance();
          if (sectors && sectors.length > 0) {
            this.sectorCache = { data: sectors, expires: Date.now() + 60000 };
            return sectors;
          }
        } catch {
          // fallback
        }
      }
    }

    return [];
  }

  public async getHistoricalPrices(
    symbol: string,
    days = 30,
    forceDemo?: boolean
  ): Promise<HistoricalPricePoint[]> {
    if (forceDemo === true) {
      return simulationProvider.getHistoricalPrices(symbol, days);
    }
    for (const p of this.providers) {
      if (await p.isAvailable()) {
        try {
          const history = await p.getHistoricalPrices(symbol, days);
          if (history && history.length > 0) return history;
        } catch {
          // fallback to next provider
        }
      }
    }

    return [];
  }
}

export const unifiedMarketProvider = new UnifiedMarketProvider();

