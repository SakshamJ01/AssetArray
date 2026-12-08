import { useState, useEffect, useCallback } from "react";
import { Alert } from "react-native";
import {
  CurrencyCode,
  loadCurrencyPreference,
  saveCurrencyPreference,
} from "../services/currency";
import { Client } from "../types/wealth";

export interface UseMarketDataOptions {
  onClientsValuationUpdate?: (updater: (prevClients: Client[]) => Client[]) => void;
}

export function useMarketData(_options: UseMarketDataOptions = {}) {
  const [activeCurrency, setActiveCurrency] = useState<CurrencyCode>("INR");

  useEffect(() => {
    void loadCurrencyPreference().then((c) => setActiveCurrency(c));
  }, []);

  const cycleCurrency = useCallback(() => {
    const list: CurrencyCode[] = ["INR", "USD", "EUR", "GBP", "AED", "SGD"];
    const nextIdx = (list.indexOf(activeCurrency) + 1) % list.length;
    const nextCurr = list[nextIdx];
    setActiveCurrency(nextCurr);
    void saveCurrencyPreference(nextCurr);
  }, [activeCurrency]);

  const refreshLiveMarketPrices = useCallback(async (
    _updater?: UseMarketDataOptions["onClientsValuationUpdate"],
  ) => {
    Alert.alert("Market refresh unavailable", "Refresh quotes from the authenticated advisory workspace.");
  }, []);
  const marketStatus = "SIMULATED" as const;

  return {
    activeCurrency,
    setActiveCurrency,
    cycleCurrency,
    isMarketRefreshing: false,
    refreshLiveMarketPrices,
    marketStatus,
  };
}
