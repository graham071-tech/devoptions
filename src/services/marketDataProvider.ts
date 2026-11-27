/**
 * Continuous, Server-Synchronized Market Data Client for DevOptions
 * - Connects to the authoritative backend engine via SSE (/api/market/stream)
 *   and REST snapshots (/api/market/snapshot), or a configured custom WebSocket,
 *   so every browser tab & device shares continuous quotes, tick histories, and candles.
 * - Cross-device & mobile resilience:
 *   1. Unified 1-second heartbeat/watchdog detects stalled SSE or WebSocket connections
 *      (even when socket readyState still reports OPEN), forces reconnection, and falls back
 *      to uncached REST snapshot polling + local monotonic continuity when unreachable.
 *   2. Mobile browser lifecycle listeners (visibilitychange, pageshow/bfcache, focus, online)
 *      and BroadcastChannel cross-tab sync keep all client instances moving seamlessly.
 *   3. Exception-isolated, snapshot-iterated observer sets safely support arbitrary numbers
 *      of concurrent observers without cross-observer interference.
 */

import { Candle, Market, Tick } from '../types/trading';
import { extractLastDigit } from '../utils/indicators';
import { SYNTHETIC_MARKETS } from '../data/syntheticMarkets';
import { storage } from './storage';

type TickCallback = (tick: Tick) => void;
type CandlesCallback = (candles: Candle[]) => void;
type HistoryCallback = (symbol: string, ticks: Tick[]) => void;
type ConnectionStateCallback = (connected: boolean, source: 'live' | 'demo', latencyMs: number) => void;

export interface MarketProviderConfig {
  providerType: 'demo' | 'custom_ws';
  customWsUrl?: string;
  customApiKey?: string;
  reconnectIntervalMs: number;
}

export interface MarketSnapshotResponse {
  symbol: string;
  currentQuote: number;
  direction: 'up' | 'down' | 'flat';
  lastDigit: number;
  lastTickEpoch: number;
  serverTime: number;
  ticks: Tick[];
  candles: Candle[];
  tickAtTarget?: Tick | null;
}

export interface MarketHealthSnapshot {
  isConnected: boolean;
  dataSource: 'live' | 'demo';
  latencyMs: number;
  currentSymbol: string;
  lastServerTickAt: number;
  lastSseTickAt: number;
  lastWsTickAt: number;
  localFallbackActive: boolean;
  observers: {
    ticks: number;
    botTicks: number;
    candles: number;
    history: number;
    connection: number;
    total: number;
  };
}

interface SymbolCache {
  ticks: Tick[];
  candles: Candle[];
  lastQuote: number;
}

const MAX_CLIENT_TICKS = 240;
const MAX_CLIENT_CANDLES = 100;
const CANDLE_MS = 60000;
const WATCHDOG_INTERVAL_MS = 1000;
const SSE_STALE_THRESHOLD_MS = 2500;
const SSE_RECONNECT_COOLDOWN_MS = 12000;
const WS_HEARTBEAT_INTERVAL_MS = 10000;
const WS_STALE_THRESHOLD_MS = 6000;
const WS_MAX_RECONNECT_ATTEMPTS = 3;
const BROADCAST_CHANNEL_NAME = 'devoptions_market_feed_v1';

export class MarketDataProviderService {
  private currentMarket: Market;
  private currentSymbol: string;
  private config: MarketProviderConfig = {
    providerType: 'demo',
    reconnectIntervalMs: 3000,
  };

  private ws: WebSocket | null = null;
  private wsHeartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private wsReconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private wsReconnectAttempts = 0;
  private lastWsTickAt = 0;

  private eventSource: EventSource | null = null;
  private watchdogInterval: ReturnType<typeof setInterval> | null = null;
  private fallbackSimInterval: ReturnType<typeof setInterval> | null = null;
  private broadcastChannel: BroadcastChannel | null = null;

  private isConnected: boolean = true;
  private latencyMs: number = 14;
  private dataSource: 'live' | 'demo' = 'demo';
  private started = false;

  private pollInFlight = false;
  private lastServerTickAt = 0;
  private lastSseTickAt = 0;
  private lastStreamAttemptAt = 0;
  private stalePollCount = 0;
  private localFallbackActive = false;
  private localTicksSinceProbe = 0;

  private tickListeners: Set<TickCallback> = new Set();
  private botTickListeners: Set<TickCallback> = new Set();
  private candleListeners: Set<CandlesCallback> = new Set();
  private historyListeners: Set<HistoryCallback> = new Set();
  private connectionListeners: Set<ConnectionStateCallback> = new Set();

  private symbolCache: Map<string, SymbolCache> = new Map();
  private lastEmittedEpochBySymbol: Map<string, number> = new Map();
  private lastServerEpochBySymbol: Map<string, number> = new Map();
  private lastQuote: number = 6124.5;
  private lifecycleCleanup: (() => void) | null = null;

  constructor(options: { autoStart?: boolean } = {}) {
    const autoStart = options.autoStart !== false;
    const savedSymbol = typeof window !== 'undefined' ? storage.getSelectedMarketSymbol() : 'R_100';
    const initialMarket =
      SYNTHETIC_MARKETS.find((m) => m.symbol === savedSymbol) || SYNTHETIC_MARKETS[0];
    this.currentMarket = initialMarket;
    this.currentSymbol = initialMarket.symbol;

    if (!autoStart) {
      return;
    }

    if (typeof window !== 'undefined') {
      this.bindBrowserLifecycle();
      this.initBroadcastChannel();
      this.connectServerStream();
      void this.syncMarketSnapshot(this.currentSymbol, true);
    } else {
      // Non-browser environment (e.g. direct Node unit tests)
      this.seedOfflineHistory(this.currentMarket);
      this.startOfflineFallback();
    }
  }

  public getProviderConfig(): MarketProviderConfig {
    return { ...this.config };
  }

  public getHealthSnapshot(): MarketHealthSnapshot {
    const ticks = this.tickListeners.size;
    const botTicks = this.botTickListeners.size;
    const candles = this.candleListeners.size;
    const history = this.historyListeners.size;
    const connection = this.connectionListeners.size;
    return {
      isConnected: this.isConnected,
      dataSource: this.dataSource,
      latencyMs: this.latencyMs,
      currentSymbol: this.currentSymbol,
      lastServerTickAt: this.lastServerTickAt,
      lastSseTickAt: this.lastSseTickAt,
      lastWsTickAt: this.lastWsTickAt,
      localFallbackActive: this.localFallbackActive,
      observers: {
        ticks,
        botTicks,
        candles,
        history,
        connection,
        total: ticks + botTicks + candles + history + connection,
      },
    };
  }

  public configureProvider(newConfig: Partial<MarketProviderConfig>) {
    this.config = { ...this.config, ...newConfig };
    if (this.config.providerType === 'custom_ws' && this.config.customWsUrl) {
      this.wsReconnectAttempts = 0;
      this.connectCustomWs(this.config.customWsUrl);
    } else {
      this.disconnectWs();
      this.dataSource = 'demo';
      if (typeof window !== 'undefined') {
        this.bindBrowserLifecycle();
        this.initBroadcastChannel();
        this.connectServerStream(true);
        void this.syncMarketSnapshot(this.currentSymbol, true);
      } else {
        this.startOfflineFallback();
      }
      this.notifyConnectionState();
    }
  }

  public setMarket(market: Market) {
    const symbolChanged = this.currentSymbol !== market.symbol;
    this.currentMarket = market;
    this.currentSymbol = market.symbol;
    this.stalePollCount = 0;

    if (typeof window !== 'undefined') {
      storage.saveSelectedMarketSymbol(market.symbol);
      this.ensureBrowserFeedActive();
    }

    const cached = this.symbolCache.get(market.symbol);
    if (cached && cached.ticks.length > 0) {
      this.lastQuote = cached.lastQuote;
    }

    if (symbolChanged || !cached || cached.ticks.length === 0) {
      if (this.dataSource === 'live' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ subscribe_ticks: this.currentSymbol }));
        } catch {
          this.handleStaleWsSocket();
        }
      } else if (typeof window !== 'undefined') {
        void this.syncMarketSnapshot(market.symbol, true);
      } else {
        this.seedOfflineHistory(market);
      }
    }
  }

  public getCurrentQuote(): number {
    const cached = this.symbolCache.get(this.currentSymbol);
    if (cached && Number.isFinite(cached.lastQuote) && cached.lastQuote > 0) {
      return cached.lastQuote;
    }
    return this.lastQuote;
  }

  public getCandles(): Candle[] {
    const cached = this.symbolCache.get(this.currentSymbol);
    return cached ? [...cached.candles] : [];
  }

  public getPriceHistory(count = 120): { time: number; price: number }[] {
    const cached = this.symbolCache.get(this.currentSymbol);
    if (!cached || cached.ticks.length === 0) return [];
    return cached.ticks.slice(-count).map((t) => ({ time: t.epoch, price: t.quote }));
  }

  public getTickHistory(symbol = this.currentSymbol, count = 200): Tick[] {
    const cached = this.symbolCache.get(symbol);
    if (!cached) return [];
    return cached.ticks.slice(-count);
  }

  public isFeedHealthy(): boolean {
    return this.isConnected && Number.isFinite(this.getCurrentQuote()) && this.getCurrentQuote() > 0;
  }

  /**
   * Snapshot-iterated, exception-isolated observer dispatch so multiple concurrent
   * observers can subscribe/unsubscribe freely without ever disrupting sibling listeners.
   */
  private notifyObservers<T extends (...args: any[]) => void>(
    listeners: Set<T>,
    invoke: (cb: T) => void
  ) {
    if (listeners.size === 0) return;
    for (const cb of Array.from(listeners)) {
      if (!listeners.has(cb)) continue;
      try {
        invoke(cb);
      } catch {
        // Isolate observer callback failures so remaining observers still receive market data
      }
    }
  }

  private ensureBrowserFeedActive() {
    if (typeof window === 'undefined') return;
    if (this.config.providerType === 'custom_ws' && this.config.customWsUrl) {
      if (!this.ws && !this.wsReconnectTimeout) {
        this.bindBrowserLifecycle();
        this.connectCustomWs(this.config.customWsUrl);
      }
      return;
    }
    if (!this.started || (!this.watchdogInterval && !this.fallbackSimInterval)) {
      this.bindBrowserLifecycle();
      this.initBroadcastChannel();
      this.connectServerStream();
    }
  }

  public subscribeToTicks(cb: TickCallback): () => void {
    this.tickListeners.add(cb);
    this.ensureBrowserFeedActive();
    return () => this.tickListeners.delete(cb);
  }

  public subscribeToHistory(cb: HistoryCallback): () => void {
    this.historyListeners.add(cb);
    this.ensureBrowserFeedActive();

    const cached = this.symbolCache.get(this.currentSymbol);
    if (cached && cached.ticks.length > 0) {
      const symbolSnapshot = this.currentSymbol;
      const ticksSnapshot = [...cached.ticks];
      queueMicrotask(() => {
        if (!this.historyListeners.has(cb)) return;
        try {
          cb(symbolSnapshot, ticksSnapshot);
        } catch {
          // ignore
        }
      });
    }

    return () => this.historyListeners.delete(cb);
  }

  /**
   * Realistic 1-second bot stream aligned with the continuous market ticks.
   */
  public subscribeToBotTicks(cb: TickCallback): () => void {
    this.botTickListeners.add(cb);
    this.ensureBrowserFeedActive();
    return () => {
      this.botTickListeners.delete(cb);
    };
  }

  public subscribeToCandles(cb: CandlesCallback): () => void {
    this.candleListeners.add(cb);
    this.ensureBrowserFeedActive();

    const cached = this.symbolCache.get(this.currentSymbol);
    if (cached && cached.candles.length > 0) {
      const candlesSnapshot = [...cached.candles];
      queueMicrotask(() => {
        if (!this.candleListeners.has(cb)) return;
        try {
          cb(candlesSnapshot);
        } catch {
          // ignore
        }
      });
    }

    return () => this.candleListeners.delete(cb);
  }

  public subscribeToConnection(cb: ConnectionStateCallback): () => void {
    this.connectionListeners.add(cb);
    this.ensureBrowserFeedActive();
    try {
      cb(this.isConnected, this.dataSource, this.latencyMs);
    } catch {
      // ignore
    }
    return () => this.connectionListeners.delete(cb);
  }

  public reconnect() {
    this.stalePollCount = 0;
    this.localFallbackActive = false;
    this.wsReconnectAttempts = 0;
    if (this.config.providerType === 'custom_ws' && this.config.customWsUrl) {
      this.bindBrowserLifecycle();
      this.connectCustomWs(this.config.customWsUrl);
    } else if (typeof window !== 'undefined') {
      this.bindBrowserLifecycle();
      this.initBroadcastChannel();
      this.connectServerStream(true);
      void this.syncMarketSnapshot(this.currentSymbol, true);
    } else {
      this.startOfflineFallback();
    }
  }

  public disconnect() {
    this.disconnectWs();
    this.disconnectServerStream();
    this.stopWatchdog();
    this.stopOfflineFallback();
    this.closeBroadcastChannel();
    if (this.lifecycleCleanup) {
      this.lifecycleCleanup();
      this.lifecycleCleanup = null;
    }
    this.isConnected = false;
    this.notifyConnectionState();
  }

  public connect(_appId?: string, token?: string) {
    if (token && this.config.customWsUrl) {
      this.configureProvider({ providerType: 'custom_ws' });
    } else {
      this.configureProvider({ providerType: 'demo' });
    }
  }

  public async fetchMarketSnapshot(
    symbol: string,
    atEpoch?: number
  ): Promise<MarketSnapshotResponse | null> {
    if (typeof fetch === 'undefined') return null;
    try {
      const qs = new URLSearchParams({
        symbol,
        _t: String(Date.now()),
      });
      if (atEpoch && Number.isFinite(atEpoch)) {
        qs.set('atEpoch', String(Math.floor(atEpoch)));
      }
      const startedAt = Date.now();
      const res = await fetch(`/api/market/snapshot?${qs.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as MarketSnapshotResponse;
      if (!data || typeof data !== 'object' || !Array.isArray(data.ticks) || data.ticks.length === 0) {
        return null;
      }
      this.latencyMs = Math.max(4, Date.now() - startedAt);
      this.mergeSymbolSnapshot(data.symbol, data.ticks, data.candles || []);
      return data;
    } catch {
      return null;
    }
  }

  public async syncMarketSnapshot(symbol: string, emitLatest = false): Promise<void> {
    const snap = await this.fetchMarketSnapshot(symbol);
    if (!snap || snap.ticks.length === 0) return;

    const latest = snap.ticks[snap.ticks.length - 1];
    const prevServerEpoch = this.lastServerEpochBySymbol.get(snap.symbol) ?? 0;
    if (latest.epoch > prevServerEpoch) {
      this.lastServerEpochBySymbol.set(snap.symbol, latest.epoch);
      this.lastServerTickAt = Date.now();
      this.stalePollCount = 0;
      this.localFallbackActive = false;
    }

    if (snap.symbol === this.currentSymbol) {
      this.lastQuote = snap.currentQuote;
      this.isConnected = true;
      this.notifyConnectionState();
    }

    const ticksCopy = [...snap.ticks];
    this.notifyObservers(this.historyListeners, (cb) => cb(snap.symbol, ticksCopy));

    if (snap.symbol === this.currentSymbol && Array.isArray(snap.candles) && snap.candles.length > 0) {
      const candlesCopy = [...snap.candles];
      this.notifyObservers(this.candleListeners, (cb) => cb(candlesCopy));
    }

    if (emitLatest && snap.symbol === this.currentSymbol) {
      const prevEmitted = this.lastEmittedEpochBySymbol.get(snap.symbol) ?? 0;
      if (latest.epoch > prevEmitted) {
        this.emitTick(latest, 'server');
      }
    }
  }

  private mergeSymbolSnapshot(symbol: string, ticks: Tick[], candles: Candle[]) {
    const existing = this.symbolCache.get(symbol);
    const mergedMap = new Map<number, Tick>();

    if (existing) {
      for (const t of existing.ticks) mergedMap.set(t.epoch, t);
    }
    for (const t of ticks) {
      if (t && Number.isFinite(t.epoch) && Number.isFinite(t.quote)) {
        mergedMap.set(t.epoch, t);
      }
    }

    const sorted = Array.from(mergedMap.values())
      .sort((a, b) => a.epoch - b.epoch)
      .slice(-MAX_CLIENT_TICKS);

    let nextCandles = candles.length > 0 ? [...candles] : existing?.candles ? [...existing.candles] : [];
    const lastTick = sorted[sorted.length - 1];

    // Keep live 1-minute candle updated on tick updates when snapshot did not replace candles
    if (candles.length === 0 && lastTick) {
      const bucket = Math.floor(lastTick.epoch / CANDLE_MS) * CANDLE_MS;
      const tail = nextCandles[nextCandles.length - 1];
      if (tail && tail.epoch === bucket) {
        nextCandles[nextCandles.length - 1] = {
          ...tail,
          close: lastTick.quote,
          high: Math.max(tail.high, lastTick.quote),
          low: Math.min(tail.low, lastTick.quote),
        };
      } else {
        nextCandles.push({
          epoch: bucket,
          open: lastTick.quote,
          high: lastTick.quote,
          low: lastTick.quote,
          close: lastTick.quote,
        });
        if (nextCandles.length > MAX_CLIENT_CANDLES) {
          nextCandles = nextCandles.slice(-MAX_CLIENT_CANDLES);
        }
      }
    }

    this.symbolCache.set(symbol, {
      ticks: sorted,
      candles: nextCandles,
      lastQuote: lastTick ? lastTick.quote : existing?.lastQuote || this.lastQuote,
    });
  }

  private initBroadcastChannel() {
    if (this.broadcastChannel || typeof BroadcastChannel === 'undefined') return;
    try {
      const bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      bc.onmessage = (event: MessageEvent) => {
        try {
          const msg = event?.data;
          if (!msg || msg.type !== 'server_frame' || !msg.payload) return;
          this.lastServerTickAt = Date.now();
          this.stalePollCount = 0;
          this.localFallbackActive = false;
          this.handleServerFrame(msg.payload, true, false);
        } catch {
          // ignore malformed broadcast messages
        }
      };
      this.broadcastChannel = bc;
    } catch {
      this.broadcastChannel = null;
    }
  }

  private closeBroadcastChannel() {
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {
        // ignore
      }
      this.broadcastChannel = null;
    }
  }

  private bindBrowserLifecycle() {
    if (this.lifecycleCleanup || typeof window === 'undefined') return;

    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      this.stalePollCount = 0;

      const now = Date.now();
      if (this.config.providerType === 'custom_ws' && this.config.customWsUrl) {
        const wsStale =
          !this.ws ||
          this.ws.readyState !== WebSocket.OPEN ||
          (this.lastWsTickAt > 0 && now - this.lastWsTickAt > WS_STALE_THRESHOLD_MS);
        if (wsStale) {
          this.handleStaleWsSocket();
        }
        return;
      }

      void this.syncMarketSnapshot(this.currentSymbol, true);

      const esStale =
        typeof EventSource !== 'undefined' &&
        (!this.eventSource ||
          this.eventSource.readyState !== EventSource.OPEN ||
          this.lastSseTickAt === 0 ||
          now - this.lastSseTickAt > SSE_STALE_THRESHOLD_MS);

      if (this.config.providerType === 'demo' && esStale) {
        this.connectServerStream(true);
      }
    };

    const handlePageShow = (event: Event) => {
      const pageEvent = event as PageTransitionEvent;
      if (pageEvent?.persisted || (typeof document !== 'undefined' && document.visibilityState !== 'hidden')) {
        handleResume();
      }
    };

    const handleOnline = () => {
      this.stalePollCount = 0;
      this.localFallbackActive = false;
      this.wsReconnectAttempts = 0;
      if (this.config.providerType === 'custom_ws' && this.config.customWsUrl) {
        this.connectCustomWs(this.config.customWsUrl);
        return;
      }
      void this.syncMarketSnapshot(this.currentSymbol, true);
      if (this.config.providerType === 'demo') {
        this.connectServerStream(true);
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResume);
    }
    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleResume);
    window.addEventListener('pageshow', handlePageShow);

    this.lifecycleCleanup = () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResume);
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }

  private connectServerStream(forceReset = false) {
    if (typeof window === 'undefined') return;
    if (this.eventSource && !forceReset) {
      this.ensureWatchdog();
      return;
    }

    this.disconnectServerStream();
    this.stopOfflineFallback();
    this.started = true;
    this.lastStreamAttemptAt = Date.now();
    this.ensureWatchdog();

    if (typeof EventSource === 'undefined') {
      return;
    }

    try {
      const es = new EventSource(`/api/market/stream?_t=${Date.now()}`);
      this.eventSource = es;

      es.addEventListener('init', (event: MessageEvent) => {
        try {
          const payload = JSON.parse(event.data);
          const now = Date.now();
          this.lastSseTickAt = now;
          this.lastServerTickAt = now;
          this.stalePollCount = 0;
          this.localFallbackActive = false;
          this.handleServerFrame(payload, false, true);
          this.isConnected = true;
          this.dataSource = 'demo';
          this.notifyConnectionState();
        } catch {
          // ignore malformed init frame
        }
      });

      es.addEventListener('tick', (event: MessageEvent) => {
        try {
          const payload = JSON.parse(event.data);
          const now = Date.now();
          this.lastSseTickAt = now;
          this.lastServerTickAt = now;
          this.stalePollCount = 0;
          this.localFallbackActive = false;
          this.handleServerFrame(payload, true, true);
          if (!this.isConnected) {
            this.isConnected = true;
            this.notifyConnectionState();
          }
        } catch {
          // ignore malformed tick frame
        }
      });

      es.onopen = () => {
        this.isConnected = true;
        this.stopOfflineFallback();
        this.notifyConnectionState();
        void this.syncMarketSnapshot(this.currentSymbol, true);
      };

      es.onerror = () => {
        // Trigger immediate snapshot check instead of waiting blindly for SSE reconnect
        void this.pollSnapshotOnce();
      };
    } catch {
      void this.pollSnapshotOnce();
    }
  }

  private disconnectServerStream() {
    if (this.eventSource) {
      try {
        this.eventSource.close();
      } catch {
        // ignore
      }
      this.eventSource = null;
    }
    this.started = false;
  }

  private ensureWatchdog() {
    if (this.watchdogInterval || typeof window === 'undefined') return;
    this.watchdogInterval = setInterval(() => {
      void this.runWatchdogCycle();
    }, WATCHDOG_INTERVAL_MS);
  }

  private stopWatchdog() {
    if (this.watchdogInterval) {
      clearInterval(this.watchdogInterval);
      this.watchdogInterval = null;
    }
  }

  public async runWatchdogCycle() {
    if (!this.started) return;

    const now = Date.now();

    // Custom WebSocket heartbeat & staleness detection
    if (this.config.providerType === 'custom_ws') {
      const wsOpen = Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
      if (!wsOpen) {
        if (!this.wsReconnectTimeout) {
          this.handleStaleWsSocket();
        }
        return;
      }
      if (this.lastWsTickAt > 0 && now - this.lastWsTickAt >= WS_STALE_THRESHOLD_MS) {
        this.handleStaleWsSocket();
        return;
      }
      return;
    }

    const esOpen =
      typeof EventSource !== 'undefined' &&
      Boolean(this.eventSource) &&
      this.eventSource?.readyState === EventSource.OPEN;

    // SSE is actively delivering ticks every second -> no extra HTTP polling needed
    if (esOpen && this.lastSseTickAt > 0 && now - this.lastSseTickAt < SSE_STALE_THRESHOLD_MS) {
      this.stalePollCount = 0;
      this.localFallbackActive = false;
      return;
    }

    // If mobile/browser explicitly reports offline, skip wasted network calls and keep local continuity smooth
    const browserOffline =
      typeof navigator !== 'undefined' &&
      'onLine' in navigator &&
      navigator.onLine === false;

    if (browserOffline) {
      this.localFallbackActive = true;
      this.generateMonotonicTick();
      return;
    }

    // If local continuity fallback is engaged because backend/proxy was unavailable or stalled,
    // keep prices moving every 1s locally while probing the backend every 5s for recovery.
    if (this.localFallbackActive) {
      this.generateMonotonicTick();
      this.localTicksSinceProbe += 1;
      if (this.localTicksSinceProbe >= 5) {
        this.localTicksSinceProbe = 0;
        void this.pollSnapshotOnce(true);
      }
    } else {
      await this.pollSnapshotOnce(false);
    }

    // Periodically retry establishing SSE if it dropped or stalled silently behind a proxy
    if (
      typeof EventSource !== 'undefined' &&
      now - this.lastStreamAttemptAt >= SSE_RECONNECT_COOLDOWN_MS &&
      (!this.eventSource ||
        this.eventSource.readyState === EventSource.CLOSED ||
        this.lastSseTickAt === 0 ||
        now - this.lastSseTickAt >= SSE_RECONNECT_COOLDOWN_MS)
    ) {
      this.connectServerStream(true);
    }
  }

  private async pollSnapshotOnce(probeOnly = false) {
    if (this.pollInFlight || !this.started || this.config.providerType !== 'demo') return;
    this.pollInFlight = true;
    try {
      const snap = await this.fetchMarketSnapshot(this.currentSymbol);
      if (snap && snap.ticks.length > 0) {
        const latest = snap.ticks[snap.ticks.length - 1];
        const prevServerEpoch = this.lastServerEpochBySymbol.get(snap.symbol) ?? 0;
        const prevEmittedEpoch = this.lastEmittedEpochBySymbol.get(snap.symbol) ?? 0;
        const serverAdvanced = latest.epoch > prevServerEpoch || prevServerEpoch === 0;

        if (serverAdvanced) {
          this.lastServerEpochBySymbol.set(snap.symbol, latest.epoch);
          this.lastServerTickAt = Date.now();
          this.stalePollCount = 0;

          const wasRecoveringFromFallback = this.localFallbackActive;
          const hadMultiTickGap = prevEmittedEpoch > 0 && latest.epoch - prevEmittedEpoch > 2500;
          this.localFallbackActive = false;
          this.localTicksSinceProbe = 0;

          if (wasRecoveringFromFallback || hadMultiTickGap || prevEmittedEpoch === 0) {
            const ticksCopy = [...snap.ticks];
            this.notifyObservers(this.historyListeners, (cb) => cb(snap.symbol, ticksCopy));
          }
          if (snap.symbol === this.currentSymbol && snap.candles?.length > 0) {
            const candlesCopy = [...snap.candles];
            this.notifyObservers(this.candleListeners, (cb) => cb(candlesCopy));
          }

          if (latest.epoch > prevEmittedEpoch) {
            this.emitTick(latest, 'server');
          } else if (wasRecoveringFromFallback) {
            this.lastEmittedEpochBySymbol.set(snap.symbol, latest.epoch);
            this.lastQuote = latest.quote;
            if (snap.symbol === this.currentSymbol) {
              this.notifyObservers(this.tickListeners, (cb) => cb(latest));
              this.notifyObservers(this.botTickListeners, (cb) => cb(latest));
            }
          }

          if (!this.isConnected) {
            this.isConnected = true;
            this.notifyConnectionState();
          }
          return;
        }
      }

      if (!probeOnly) {
        this.stalePollCount += 1;
        if (this.stalePollCount >= 2) {
          this.localFallbackActive = true;
          this.localTicksSinceProbe = 0;
          this.generateMonotonicTick();
        }
      }
    } finally {
      this.pollInFlight = false;
    }
  }

  private emitTick(tick: Tick, source: 'server' | 'custom_ws' | 'local' = 'local') {
    if (!tick || !Number.isFinite(tick.quote)) return;
    const prevEmitted = this.lastEmittedEpochBySymbol.get(tick.symbol) ?? 0;
    if (tick.epoch <= prevEmitted) return;

    this.lastEmittedEpochBySymbol.set(tick.symbol, tick.epoch);
    this.mergeSymbolSnapshot(tick.symbol, [tick], []);

    if (tick.symbol === this.currentSymbol) {
      this.lastQuote = tick.quote;
      this.isConnected = true;
      this.notifyObservers(this.tickListeners, (cb) => cb(tick));
      this.notifyObservers(this.botTickListeners, (cb) => cb(tick));

      const cached = this.symbolCache.get(tick.symbol);
      if (cached && cached.candles.length > 0 && source !== 'server') {
        const candlesCopy = [...cached.candles];
        this.notifyObservers(this.candleListeners, (cb) => cb(candlesCopy));
      } else if (cached && cached.candles.length > 0) {
        const candlesCopy = [...cached.candles];
        this.notifyObservers(this.candleListeners, (cb) => cb(candlesCopy));
      }
    }
  }

  private handleServerFrame(
    payload: { serverTime?: number; ticks?: Record<string, Tick> },
    emitToListeners: boolean,
    broadcast = false
  ) {
    if (!payload?.ticks) return;
    if (payload.serverTime) {
      const lag = Math.abs(Date.now() - payload.serverTime);
      if (lag < 5000) {
        this.latencyMs = Math.max(8, Math.min(180, lag));
      }
    }

    if (broadcast && this.broadcastChannel && emitToListeners) {
      try {
        this.broadcastChannel.postMessage({ type: 'server_frame', payload });
      } catch {
        // ignore channel closed / unsupported
      }
    }

    Object.entries(payload.ticks).forEach(([symbol, tick]) => {
      if (!tick || !Number.isFinite(tick.quote)) return;
      const prevServerEpoch = this.lastServerEpochBySymbol.get(symbol) ?? 0;
      if (tick.epoch > prevServerEpoch) {
        this.lastServerEpochBySymbol.set(symbol, tick.epoch);
      }

      const prevEmitted = this.lastEmittedEpochBySymbol.get(symbol) ?? 0;
      if (tick.epoch <= prevEmitted) {
        return;
      }

      this.mergeSymbolSnapshot(symbol, [tick], []);

      if (symbol === this.currentSymbol) {
        this.lastQuote = tick.quote;
        if (emitToListeners) {
          this.lastEmittedEpochBySymbol.set(symbol, tick.epoch);
          this.notifyObservers(this.tickListeners, (cb) => cb(tick));
          this.notifyObservers(this.botTickListeners, (cb) => cb(tick));
          const cached = this.symbolCache.get(symbol);
          if (cached && cached.candles.length > 0) {
            const candlesCopy = [...cached.candles];
            this.notifyObservers(this.candleListeners, (cb) => cb(candlesCopy));
          }
        }
      }
    });
  }

  private connectCustomWs(url: string) {
    this.disconnectWs();
    this.disconnectServerStream();
    this.stopOfflineFallback();
    this.started = true;
    this.ensureWatchdog();

    try {
      const socket = new WebSocket(url);
      this.ws = socket;
      this.lastWsTickAt = Date.now();

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.isConnected = true;
        this.dataSource = 'live';
        this.latencyMs = 22;
        this.wsReconnectAttempts = 0;
        this.lastWsTickAt = Date.now();
        this.stopOfflineFallback();
        this.startWsHeartbeat(socket);
        try {
          socket.send(JSON.stringify({ subscribe_ticks: this.currentSymbol }));
        } catch {
          // ignore initial subscribe error
        }
        this.notifyConnectionState();
      };

      socket.onmessage = (event) => {
        if (this.ws !== socket) return;
        this.lastWsTickAt = Date.now();
        try {
          const data = JSON.parse(event.data);
          if (data.tick) {
            this.handleCustomTick(data.tick);
          }
        } catch {
          // ignore
        }
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        this.handleStaleWsSocket();
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.handleStaleWsSocket();
      };
    } catch {
      this.handleStaleWsSocket();
    }
  }

  private startWsHeartbeat(socket: WebSocket) {
    this.stopWsHeartbeat();
    this.wsHeartbeatInterval = setInterval(() => {
      if (this.ws !== socket || socket.readyState !== WebSocket.OPEN) {
        this.stopWsHeartbeat();
        return;
      }
      if (this.lastWsTickAt > 0 && Date.now() - this.lastWsTickAt >= WS_STALE_THRESHOLD_MS) {
        this.handleStaleWsSocket();
        return;
      }
      try {
        socket.send(JSON.stringify({ ping: 1 }));
      } catch {
        this.handleStaleWsSocket();
      }
    }, WS_HEARTBEAT_INTERVAL_MS);
  }

  private stopWsHeartbeat() {
    if (this.wsHeartbeatInterval) {
      clearInterval(this.wsHeartbeatInterval);
      this.wsHeartbeatInterval = null;
    }
  }

  private handleStaleWsSocket() {
    this.stopWsHeartbeat();
    if (this.ws) {
      const dead = this.ws;
      this.ws = null;
      try {
        dead.close();
      } catch {
        // ignore
      }
    }

    if (this.config.providerType !== 'custom_ws' || !this.config.customWsUrl) {
      this.fallbackToServerStream();
      return;
    }

    this.wsReconnectAttempts += 1;
    if (this.wsReconnectAttempts > WS_MAX_RECONNECT_ATTEMPTS) {
      this.fallbackToServerStream();
      return;
    }

    if (this.wsReconnectTimeout) return;
    const delayMs = Math.min(10000, (this.config.reconnectIntervalMs || 3000) * this.wsReconnectAttempts);
    this.wsReconnectTimeout = setTimeout(() => {
      this.wsReconnectTimeout = null;
      if (this.config.providerType === 'custom_ws' && this.config.customWsUrl && this.started) {
        this.connectCustomWs(this.config.customWsUrl);
      }
    }, delayMs);
  }

  private disconnectWs() {
    this.stopWsHeartbeat();
    if (this.wsReconnectTimeout) {
      clearTimeout(this.wsReconnectTimeout);
      this.wsReconnectTimeout = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close();
      } catch {
        // ignore
      }
    }
  }

  private fallbackToServerStream() {
    this.disconnectWs();
    this.dataSource = 'demo';
    this.isConnected = true;
    if (typeof window !== 'undefined') {
      this.bindBrowserLifecycle();
      this.initBroadcastChannel();
      this.connectServerStream(true);
      void this.syncMarketSnapshot(this.currentSymbol, true);
    } else {
      this.startOfflineFallback();
    }
    this.notifyConnectionState();
  }

  private handleCustomTick(data: { quote: number; epoch?: number }) {
    const prevQuote = this.getCurrentQuote();
    const quote = Number(data.quote);
    const direction: 'up' | 'down' | 'flat' =
      quote > prevQuote ? 'up' : quote < prevQuote ? 'down' : 'flat';
    const lastDigit = extractLastDigit(quote, this.currentMarket.decimals);
    const tick: Tick = {
      epoch: data.epoch ? data.epoch * 1000 : Date.now(),
      quote,
      symbol: this.currentSymbol,
      direction,
      lastDigit,
    };

    this.emitTick(tick, 'custom_ws');
  }

  // Offline/Node-test fallback ONLY (used in non-browser contexts)
  private startOfflineFallback() {
    this.stopOfflineFallback();
    this.isConnected = true;
    this.fallbackSimInterval = setInterval(() => {
      this.generateMonotonicTick();
    }, 1000);
  }

  private stopOfflineFallback() {
    if (this.fallbackSimInterval) {
      clearInterval(this.fallbackSimInterval);
      this.fallbackSimInterval = null;
    }
  }

  private seedOfflineHistory(market: Market) {
    let base = 6124.5;
    if (market.symbol.includes('CRASH')) base = 10500;
    else if (market.symbol.includes('BOOM')) base = 8200;
    else if (market.symbol.includes('75')) base = 7500;
    else if (market.symbol.includes('50')) base = 4850;
    else if (market.symbol.includes('25')) base = 2450;
    else if (market.symbol.includes('10')) base = 1250;

    const existing = this.symbolCache.get(market.symbol);
    if (existing && existing.ticks.length > 0) {
      this.lastQuote = existing.lastQuote;
      return;
    }

    const now = Math.floor(Date.now() / 1000) * 1000;
    const stepSize = market.pipSize || 0.01;
    const ticks: Tick[] = [];
    let p = base;
    for (let i = 79; i >= 0; i--) {
      const next = Number(Math.max(stepSize, p + (Math.random() - 0.498) * stepSize * 14).toFixed(market.decimals));
      const direction: 'up' | 'down' | 'flat' = next > p ? 'up' : next < p ? 'down' : 'flat';
      p = next;
      ticks.push({
        epoch: now - i * 1000,
        quote: p,
        symbol: market.symbol,
        direction,
        lastDigit: extractLastDigit(p, market.decimals),
      });
    }
    this.symbolCache.set(market.symbol, { ticks, candles: [], lastQuote: p });
    this.lastQuote = p;
    const ticksCopy = [...ticks];
    this.notifyObservers(this.historyListeners, (cb) => cb(market.symbol, ticksCopy));
  }

  private generateMonotonicTick() {
    const existing = this.symbolCache.get(this.currentSymbol);
    if (!existing || existing.ticks.length === 0) {
      this.seedOfflineHistory(this.currentMarket);
    }
    const prev = this.getCurrentQuote();
    const stepSize = this.currentMarket.pipSize || 0.01;
    const rawDelta = (Math.random() - 0.495) * stepSize * 18;
    // Avoid zero-change flat stagnation on coarse decimals during fallback continuity
    const delta = Math.abs(rawDelta) < stepSize ? (Math.random() < 0.5 ? stepSize : -stepSize) * 2 : rawDelta;
    const next = Number(Math.max(stepSize, prev + delta).toFixed(this.currentMarket.decimals));
    const prevEmitted = this.lastEmittedEpochBySymbol.get(this.currentSymbol) ?? 0;
    const alignedNow = Math.floor(Date.now() / 1000) * 1000;
    const epoch = Math.max(alignedNow, prevEmitted + 1000);

    const tick: Tick = {
      epoch,
      quote: next,
      symbol: this.currentSymbol,
      direction: next > prev ? 'up' : next < prev ? 'down' : 'flat',
      lastDigit: extractLastDigit(next, this.currentMarket.decimals),
    };
    this.emitTick(tick, 'local');
  }

  private notifyConnectionState() {
    this.notifyObservers(this.connectionListeners, (cb) =>
      cb(this.isConnected, this.dataSource, this.latencyMs)
    );
  }
}

export const marketDataProvider = new MarketDataProviderService();
export const derivWsService = marketDataProvider;
