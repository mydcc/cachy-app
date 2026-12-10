/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/*
 * Copyright (C) 2026 MYDCT
 *
 * Technicals Service
 * Manages the lifecycle of the technical indicators worker and 
 * provides high-performance calculation routing.
 */

import { Decimal } from "decimal.js";
import { browser } from "$app/env";
import { logger } from "./logger";
import type { IndicatorSettings } from "../types/indicators";
import { indicatorState } from "../stores/indicator.svelte";
import type { Kline, TechnicalsData, IndicatorResult, KlineBuffers } from "./technicalsTypes";
import { getEmptyData } from "./technicalsTypes";
import { toNumFast } from "../utils/fastConversion";
import { calculationStrategy, type CalculationEngine } from "./calculationStrategy";
import { calculateAllIndicators, completeEngineResult } from "../utils/technicalsCalculator";
import { getCapabilities } from "./capabilityDetection";
import { toastService } from "./toastService.svelte";
import { generateId } from "../utils/utils";
import { safeLocalStorage } from "../utils/storageWrapper";

export { JSIndicators } from "../utils/indicators";
export type { Kline, TechnicalsData, IndicatorResult };

let MAX_CACHE_SIZE = 100;
let CACHE_TTL_MS = 60 * 1000;

export function updateCacheSettings(cacheSize: number, cacheTTL: number) {
  MAX_CACHE_SIZE = cacheSize;
  CACHE_TTL_MS = cacheTTL * 1000;
}

const calculationCache = new Map<string, TechnicalsResultCacheEntry>();

interface TechnicalsResultCacheEntry {
  data: TechnicalsData;
  timestamp: number;
  lastAccessed: number;
}

let lastCleanupTime = 0;
const CLEANUP_INTERVAL_MS = 30000;

function cleanupStaleCache() {
  const now = Date.now();
  if (now - lastCleanupTime < CLEANUP_INTERVAL_MS) return;
  lastCleanupTime = now;
  const staleKeys: string[] = [];
  calculationCache.forEach((entry, key) => {
    if (now - entry.timestamp > CACHE_TTL_MS) staleKeys.push(key);
  });
  staleKeys.forEach(key => calculationCache.delete(key));
}

// --- Worker Manager (Singleton) ---
class TechnicalsWorkerManager {
  private worker: Worker | null = null;
  private pendingResolves: Map<string, (value: { data: TechnicalsData; buffers?: KlineBuffers }) => void> = new Map();
  private pendingRejects: Map<string, (reason?: unknown) => void> = new Map();
  private pendingTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
  private consecutiveFailures = 0;
  private isDisabled = false;

  getWorker(): Worker | null {
    if (!browser || this.isDisabled) return null;
    if (!this.worker) this.initWorker();
    return this.worker;
  }

  private initWorker() {
    if (!browser) return;
    try {
      // name property for easier debugging in browser tools
      this.worker = new Worker(new URL("../workers/technicals.worker.ts", import.meta.url), { 
        type: "module",
        name: "TechnicalsWorker"
      });
      
      this.worker.onmessage = this.handleMessage.bind(this);
      this.worker.onerror = this.handleError.bind(this);
      
      logger.debug('technicals', "Worker instance created.");
    } catch (e) {
      logger.error('technicals', "Worker Creation Failed", e);
      this.isDisabled = true;
    }
  }

  private handleMessage(e: MessageEvent) {
    const { id, payload, error, buffers } = e.data;
    if (id && this.pendingResolves.has(id)) {
      const timer = this.pendingTimeouts.get(id);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.pendingTimeouts.delete(id);
      }
      if (error) {
          this.pendingRejects.get(id)?.(new Error(error));
      } else {
          this.consecutiveFailures = 0; // Reset on success
          this.pendingResolves.get(id)?.({ data: payload, buffers });
      }
      this.pendingResolves.delete(id);
      this.pendingRejects.delete(id);
    }
  }

  private handleError(e: ErrorEvent) {
    // Suppress console spam if already failing
    if (this.isDisabled) return;

    const errorMsg = e.message || "Evaluation Error or COEP/CORS Block";
    logger.error('technicals', `Worker Crash: ${errorMsg}`, e);
    
    if (this.worker) { 
        this.worker.terminate(); 
        this.worker = null; 
    }
    
    this.consecutiveFailures++;
    if (this.consecutiveFailures > 2) {
        logger.warn('technicals', "Disabling Web Worker due to persistent errors. Falling back to Main Thread ACE.");
        this.isDisabled = true;
    }

    this.pendingTimeouts.forEach((timer) => clearTimeout(timer));
    this.pendingTimeouts.clear();
    this.pendingRejects.forEach((reject) => reject(new Error(`workerErrors.eventError: ${errorMsg}`)));
    this.pendingResolves.clear();
    this.pendingRejects.clear();
  }

  /**
   * Terminates the worker and fails every pending request (BUG-0725).
   *
   * Registered on `pagehide` once the manager exists; public so a test or a
   * future teardown path can call it directly.
   */
  public terminate(): void {
    this.pendingTimeouts.forEach((timer) => clearTimeout(timer));
    this.pendingTimeouts.clear();
    this.pendingRejects.forEach((reject) => reject(new Error("workerErrors.terminated")));
    this.pendingResolves.clear();
    this.pendingRejects.clear();
    this.worker?.terminate();
    this.worker = null;
    // `isDisabled` is deliberately not reset: if the worker was crash-looping,
    // a pagehide/teardown must not make the breaker retry it.
  }

  public async postMessage(message: { type: string; payload: Record<string, unknown> }, transfer: Transferable[] = []): Promise<{ data: TechnicalsData; buffers?: KlineBuffers }> {
    const w = this.getWorker();
    if (!w) throw new Error("workerErrors.notAvailable");
    
    const id = generateId();
    return new Promise((resolve, reject) => {
      this.pendingResolves.set(id, resolve);
      this.pendingRejects.set(id, reject);
      try {
        w.postMessage({ ...message, id }, transfer);
      } catch (error) {
        // DataCloneError or a terminated worker: without this the two maps
        // keep the entries forever because no timer was created (BUG-0725).
        this.pendingResolves.delete(id);
        this.pendingRejects.delete(id);
        reject(error);
        return;
      }

      const timer = setTimeout(() => {
        if (this.pendingResolves.has(id)) {
          this.pendingRejects.get(id)?.(new Error("workerErrors.timeout"));
          this.pendingResolves.delete(id);
          this.pendingRejects.delete(id);
        }
        this.pendingTimeouts.delete(id);
      }, 5000);
      this.pendingTimeouts.set(id, timer);
    });
  }
  
  isHealthy(): boolean {
      // Deliberately not `worker !== null`: after a `pagehide` teardown the
      // next postMessage re-creates it through `getWorker()`. Reporting
      // unhealthy here would silently keep every calculation on the main
      // thread for the rest of a bfcache-restored session (BUG-0725 review).
      return !this.isDisabled && browser;
  }
}

const workerManager = new TechnicalsWorkerManager();

// BUG-0725: the worker previously survived page navigation and kept its timer
// map alive. `pagehide` covers bfcache too, and `{ once: true }` keeps the
// listener from piling up if the module is ever re-evaluated.
if (browser && typeof window !== "undefined") {
  // No `once`: a bfcache-restored page re-creates the worker, and the next
  // pagehide must terminate that one too.
  window.addEventListener("pagehide", () => workerManager.terminate());
}

function generateCacheKey(lastTime: number, lastPriceStr: string, len: number, firstTime: number, settings: IndicatorSettings): string {
  // `_cachedJson` is a $derived on the IndicatorManager snapshot — the WeakMap
  // fallback it replaced never hit (the settings object reference is recreated
  // each toJSON() call), so settings stringify is now cheap and correct.
  const sPart = settings?._cachedJson || JSON.stringify(settings);
  return `${lastTime}_${lastPriceStr}_${len}_${firstTime}_${sPart}`;
}

// Feature Check (Outcome of Step 7)
let capabilityCheckDone = false;
async function notifyCapabilityStatus() {
    if (!browser || capabilityCheckDone) return;
    capabilityCheckDone = true;
    
    // Check if warning has already been shown on this device
    const storageKey = 'cachy_performance_warning_shown';
    if (safeLocalStorage.getItem(storageKey)) return;
    
    // Ensure we have latest capabilities
    const caps = await getCapabilities();
    
    const missing: string[] = [];
    if (!caps.sharedMemory) missing.push("SharedMemory (COOP/COEP)");
    if (!caps.gpu) missing.push("WebGPU");
    
    if (missing.length > 0) {
        // Warning, not error - app still works via fallbacks
        const msg = `Performance Warning: Missing ${missing.join(", ")}. Using fallback engine.`;
        logger.warn('technicals', msg);
        toastService.warning(msg, 8000);
        
        // Mark as shown
        safeLocalStorage.setItem(storageKey, 'true');
    } else {
        logger.log('technicals', "All high-performance features available.");
    }
}

export const technicalsService = {
  async calculateTechnicals(klinesInput: Kline[], settings?: IndicatorSettings): Promise<TechnicalsData> {
    const finalSettings = settings || indicatorState.toJSON();
    let klines = klinesInput;
    const limit = Math.max(finalSettings.historyLimit || 750, 1);
    if (klines.length > limit) klines = klines.slice(-limit);
    if (klines.length === 0) return getEmptyData();
    
    cleanupStaleCache();
    const lastKline = klines[klines.length - 1];
    const cacheKey = generateCacheKey(lastKline.time, lastKline.close?.toString() || "0", klines.length, klines[0].time, finalSettings);

    const cached = calculationCache.get(cacheKey);
    if (cached) {
      cached.lastAccessed = Date.now();
      // Cache hits bypass the engines entirely: count them apart so the
      // per-engine Avg in the debug panel keeps reflecting real compute cost.
      calculationStrategy.recordCacheHit();
      return cached.data;
    }

    const engine = calculationStrategy.selectEngine(finalSettings);
    const startTime = performance.now();

    try {
      let finalResult: TechnicalsData | undefined;
      let usedEngine: CalculationEngine = engine;

      if (engine === 'wasm') {
        const { wasmCalculator } = await import("./wasmCalculator");
        if (wasmCalculator.isAvailable()) {
            finalResult = await wasmCalculator.calculate(klines, finalSettings);
        }
      } else if (engine === 'gpu') {
        const { webGpuCalculator, WebGpuCalculator } = await import("./webGpuCalculator");
        if (await WebGpuCalculator.isSupported()) {
            finalResult = await webGpuCalculator.calculate(klines, finalSettings);
        }
      }

      if (finalResult) {
          if (engine === 'wasm') {
              // WASM returns each indicator's latest value only, so the fields
              // derived from whole series (divergences) or from all rows
              // (summary, confluence) stayed empty and every analyst and AI
              // read saw "no divergence, score 0" (BUG-0929). A failure here
              // falls through to the catch below, i.e. to the complete TS path.
              // WebGPU is left alone: it runs the TS reference itself, so its
              // result already carries these fields (see BUG-0930).
              finalResult = completeEngineResult(finalResult, klines, finalSettings);
          }
      } else {
          // The selected engine could not serve this call (unavailable or
          // unsupported): the TS fallback is counted apart as ts-fallback so
          // the per-engine medians keep reflecting real compute cost.
          usedEngine = engine === 'ts' ? 'ts' : 'ts-fallback';
          if (workerManager.isHealthy()) {
            finalResult = await this.calculateWithWorker(klines, finalSettings);
          } else {
            finalResult = this.calculateTechnicalsInline(klines, finalSettings);
          }
      }

      calculationStrategy.recordMetrics(usedEngine, performance.now() - startTime, true, klines.length);
      calculationStrategy.recordCacheMiss();

      // Cache storage

      // Cache storage
      if (calculationCache.size >= MAX_CACHE_SIZE) {
          let oldestKey = ''; let oldestTime = Infinity;
          calculationCache.forEach((entry, key) => { if (entry.lastAccessed < oldestTime) { oldestTime = entry.lastAccessed; oldestKey = key; } });
          if (oldestKey) calculationCache.delete(oldestKey);
      }
      
      calculationCache.set(cacheKey, { data: finalResult, timestamp: Date.now(), lastAccessed: Date.now() });
      return finalResult;
    } catch (e) {
      logger.warn('technicals', "Engine fallback triggered", e);
      calculationStrategy.recordMetrics(engine, performance.now() - startTime, false, klines.length);
      calculationStrategy.recordCacheMiss();
      // Record the successful inline fallback separately so the panel
      // doesn't over-state the failed engine's failure count.
      const t0 = performance.now();
      const result = this.calculateTechnicalsInline(klines, finalSettings);
      calculationStrategy.recordMetrics('ts-fallback', performance.now() - t0, true, klines.length);
      return result;
    }
  },

  async calculateWithWorker(klines: Kline[], settings: IndicatorSettings): Promise<TechnicalsData> {
    const len = klines.length;
    const times = new Float64Array(len);
    const opens = new Float64Array(len);
    const highs = new Float64Array(len);
    const lows = new Float64Array(len);
    const closes = new Float64Array(len);
    const volumes = new Float64Array(len);

    for (let i = 0; i < len; i++) {
      const k = klines[i];
      times[i] = k.time;
      opens[i] = toNumFast(k.open);
      highs[i] = toNumFast(k.high);
      lows[i] = toNumFast(k.low);
      closes[i] = toNumFast(k.close);
      volumes[i] = toNumFast(k.volume);
    }

    const { data: result } = await workerManager.postMessage({
      type: "CALCULATE",
      payload: { times, opens, highs, lows, closes, volumes, settings }
    }, [times.buffer, opens.buffer, highs.buffer, lows.buffer, closes.buffer, volumes.buffer]);

    return result;
  },

  async initializeTechnicals(symbol: string, timeframe: string, klines: Kline[], settings?: IndicatorSettings): Promise<TechnicalsData> {
    notifyCapabilityStatus();
    if (!workerManager.isHealthy()) {
        return this.calculateTechnicalsInline(klines, settings);
    }

    try {
        const len = klines.length;
        const times = new Float64Array(len);
        const opens = new Float64Array(len);
        const highs = new Float64Array(len);
        const lows = new Float64Array(len);
        const closes = new Float64Array(len);
        const volumes = new Float64Array(len);

        for (let i = 0; i < len; i++) {
          const k = klines[i];
          times[i] = k.time;
          opens[i] = toNumFast(k.open);
          highs[i] = toNumFast(k.high);
          lows[i] = toNumFast(k.low);
          closes[i] = toNumFast(k.close);
          volumes[i] = toNumFast(k.volume);
        }

        const { data: result } = await workerManager.postMessage({
            type: "INITIALIZE",
            payload: {
                symbol, timeframe, cacheKey: `${symbol}:${timeframe}`,
                times, opens, highs, lows, closes, volumes,
                settings
            }
        }, [times.buffer, opens.buffer, highs.buffer, lows.buffer, closes.buffer, volumes.buffer]);
        return result;
    } catch {
        return this.calculateTechnicalsInline(klines, settings);
    }
  },

  async updateTechnicals(symbol: string, timeframe: string, kline: Kline, settings?: IndicatorSettings): Promise<TechnicalsData> {
    if (!workerManager.isHealthy()) {
        // Cannot update incrementally without worker. Throw to force re-init/fallback in manager.
        throw new Error("Worker unavailable for update"); 
    }

    // Errors propagate to the manager unhandled, which triggers re-init.
    // This deliberately has no try/catch: a bare `catch (e) { throw e; }`
    // wrapper behaves identically but hides that intent.
    const { data: result } = await workerManager.postMessage({
        type: "UPDATE",
        payload: {
            symbol, timeframe, cacheKey: `${symbol}:${timeframe}`,
            kline: {
                time: kline.time,
                open: toNumFast(kline.open),
                high: toNumFast(kline.high),
                low: toNumFast(kline.low),
                close: toNumFast(kline.close),
                volume: toNumFast(kline.volume || 0)
            },
            settings
        }
    });
    return result;
  },

  // Cleanup: Remove worker state to prevent leaks
  async cleanupTechnicals(symbol: string, timeframe: string) {
      if (!workerManager.isHealthy()) return;
      try {
          await workerManager.postMessage({
              type: "CLEANUP",
              payload: { symbol, timeframe, cacheKey: `${symbol}:${timeframe}` }
          });
          logger.debug('technicals', `Cleaned up worker state for ${symbol}:${timeframe}`);
      } catch (e) {
          logger.warn('technicals', `Failed to cleanup worker state for ${symbol}:${timeframe}`, e);
      }
  },

  calculateTechnicalsInline(klines: Kline[], settings?: IndicatorSettings): TechnicalsData {
    const finalSettings = settings || indicatorState.toJSON();
    const klinesDec = klines.map((k) => ({
      time: k.time, open: new Decimal(k.open), high: new Decimal(k.high), low: new Decimal(k.low), close: new Decimal(k.close), volume: new Decimal(k.volume || 0),
    }));
    return calculateAllIndicators(klinesDec, finalSettings);
  },
};
