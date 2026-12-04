import fs from 'fs';
import path from 'path';
import {
  getSupabaseClient,
  isSupabaseTransportError,
  markSupabaseUnreachable,
  shouldUseLocalFallback,
} from '../src/services/supabaseService.js';

export const PROTECTED_ADMIN_EMAIL = 'francisgraham071@gmail.com';
export const MAX_ADMIN_CONSECUTIVE_LOSSES = 3;
export const MAX_ADMIN_TOTAL_LOSSES = 5;
export const MAX_ADMIN_DAILY_TRADES = 50;
export const DEFAULT_ADMIN_MAX_LOSS = 100;

export type AdminRiskHaltCode =
  | 'MAX_CONSECUTIVE_LOSSES'
  | 'MAX_TOTAL_LOSSES'
  | 'MAX_LOSS_REACHED'
  | 'DAILY_TRADE_LIMIT';

export interface ActiveRiskReservation {
  stake: number;
  mode: 'demo' | 'real';
  isBot: boolean;
  reservedAt: number;
}

export interface AdminRiskState {
  userId: string;
  email: string;
  enabled: boolean;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  totalLosses: number;
  maxTotalLosses: number;
  configuredMaxLoss: number;
  sessionNetPnl: number;
  cumulativeLoss: number;
  activeOpenStake: number;
  remainingLossAllowance: number;
  halted: boolean;
  haltReason: string | null;
  haltCode: AdminRiskHaltCode | null;
  activeMode: 'demo' | 'real';
  botRunning: boolean;
  dailyTradeDate: string;
  dailyTradesCount: number;
  maxDailyTrades: number;
  periodStartedAt: number;
  periodResetCount: number;
  riskDefaultsVersion?: number;
  revision: number;
  processedSettlementIds: string[];
  activeTradeStakes: Record<string, ActiveRiskReservation>;
  updatedAt: number;
}

export interface PublicAdminRiskState {
  userId: string;
  enabled: boolean;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  totalLosses: number;
  maxTotalLosses: number;
  configuredMaxLoss: number;
  sessionNetPnl: number;
  cumulativeLoss: number;
  activeOpenStake: number;
  remainingLossAllowance: number;
  halted: boolean;
  haltReason: string | null;
  haltCode: AdminRiskHaltCode | null;
  activeMode: 'demo' | 'real';
  botRunning: boolean;
  dailyTradesCount: number;
  maxDailyTrades: number;
  periodStartedAt: number;
  periodResetCount: number;
  updatedAt: number;
}

export class RiskSessionError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly riskState: PublicAdminRiskState | null;

  constructor(
    status: number,
    code: string,
    message: string,
    riskState: PublicAdminRiskState | null = null
  ) {
    super(message);
    this.name = 'RiskSessionError';
    this.status = status;
    this.code = code;
    this.riskState = riskState;
  }
}

interface AdminRiskFile {
  version: number;
  states: Record<string, AdminRiskState>;
}

function resolveRiskFilePath(): string {
  if (process.env.VERCEL && process.env.NODE_ENV !== 'test') {
    return path.join('/tmp', 'devoptions-admin-risk.json');
  }
  const preferredDir = path.resolve(process.cwd(), 'data');
  try {
    if (!fs.existsSync(preferredDir)) {
      fs.mkdirSync(preferredDir, { recursive: true });
    }
    const probe = path.join(preferredDir, '.risk-probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return path.join(preferredDir, 'admin-risk.json');
  } catch {
    return path.join('/tmp', 'devoptions-admin-risk.json');
  }
}

const RISK_STATE_FILE = resolveRiskFilePath();
const MAX_PROCESSED_IDS = 500;
export const RESERVATION_STALE_MS = 10 * 60 * 1000;

function sanitizeActiveReservations(
  rawReservations: unknown,
  processedSettlementIds: string[],
  now = Date.now()
): { cleaned: Record<string, ActiveRiskReservation>; changed: boolean } {
  const cleaned: Record<string, ActiveRiskReservation> = {};
  let changed = false;
  if (!rawReservations || typeof rawReservations !== 'object' || Array.isArray(rawReservations)) {
    return { cleaned, changed: Boolean(rawReservations) };
  }
  const processedSet = new Set(processedSettlementIds);
  for (const [tradeId, entry] of Object.entries(rawReservations as Record<string, any>)) {
    const stake = Number(entry?.stake);
    const reservedAt = Number(entry?.reservedAt || 0);
    const isAlreadySettled = processedSet.has(tradeId);
    const isStale = reservedAt > 0 && now - reservedAt > RESERVATION_STALE_MS;
    if (!entry || !Number.isFinite(stake) || stake <= 0 || isAlreadySettled || isStale) {
      changed = true;
      continue;
    }
    cleaned[tradeId] = {
      stake: Number(stake.toFixed(2)),
      mode: entry.mode === 'real' ? 'real' : 'demo',
      isBot: Boolean(entry.isBot),
      reservedAt: reservedAt > 0 ? reservedAt : now,
    };
  }
  return { cleaned, changed };
}

export function isProtectedAdminUser(user?: { role?: string; email?: string } | null): boolean {
  if (!user || user.role !== 'admin' || !user.email) return false;
  const email = user.email.trim().toLowerCase();
  return email === PROTECTED_ADMIN_EMAIL || email.startsWith('francisgraham');
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.floor(num);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

function getUtcDateString(timestamp = Date.now()): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function syncDailyTradeWindow(state: AdminRiskState, now = Date.now()): boolean {
  const today = getUtcDateString(now);
  state.maxDailyTrades = clampInt(state.maxDailyTrades, 1, 10000, MAX_ADMIN_DAILY_TRADES);
  if (state.dailyTradeDate === today) {
    return false;
  }
  state.dailyTradeDate = today;
  state.dailyTradesCount = 0;
  if (state.halted && state.haltCode === 'DAILY_TRADE_LIMIT') {
    state.halted = false;
    state.haltCode = null;
    state.haltReason = null;
  }
  return true;
}

function toPublicRiskState(state: AdminRiskState): PublicAdminRiskState {
  return {
    userId: state.userId,
    enabled: state.enabled,
    consecutiveLosses: state.consecutiveLosses,
    maxConsecutiveLosses: state.maxConsecutiveLosses,
    totalLosses: state.totalLosses,
    maxTotalLosses: state.maxTotalLosses,
    configuredMaxLoss: state.configuredMaxLoss,
    sessionNetPnl: state.sessionNetPnl,
    cumulativeLoss: state.cumulativeLoss,
    activeOpenStake: state.activeOpenStake,
    remainingLossAllowance: state.remainingLossAllowance,
    halted: state.halted,
    haltReason: state.haltReason,
    haltCode: state.haltCode,
    activeMode: state.activeMode,
    botRunning: state.botRunning,
    dailyTradesCount: state.dailyTradesCount,
    maxDailyTrades: state.maxDailyTrades,
    periodStartedAt: state.periodStartedAt,
    periodResetCount: state.periodResetCount,
    updatedAt: state.updatedAt,
  };
}

function recomputeDerivedFields(raw: Partial<AdminRiskState>, fallbackEmail = ''): AdminRiskState {
  const now = Date.now();
  const today = getUtcDateString(now);
  const processedList = Array.isArray(raw.processedSettlementIds)
    ? raw.processedSettlementIds.slice(-MAX_PROCESSED_IDS)
    : [];
  const { cleaned: activeTradeStakes } = sanitizeActiveReservations(
    raw.activeTradeStakes,
    processedList,
    now
  );
  const reservations = Object.values(activeTradeStakes);
  const activeOpenStake = Number(
    reservations.reduce((sum, item) => sum + Number(item?.stake || 0), 0).toFixed(2)
  );
  const sessionNetPnl = Number.isFinite(Number(raw.sessionNetPnl)) ? Number(raw.sessionNetPnl) : 0;
  const cumulativeLoss = Number(Math.max(0, -sessionNetPnl).toFixed(2));
  const rawMaxLoss = Number(raw.configuredMaxLoss || 0);
  const shouldUpgradeLegacyDefault =
    (!raw.riskDefaultsVersion || raw.riskDefaultsVersion < 2) &&
    rawMaxLoss === 15 &&
    !raw.totalLosses &&
    !cumulativeLoss &&
    !raw.halted &&
    !raw.periodResetCount;
  const configuredMaxLoss = shouldUpgradeLegacyDefault
    ? DEFAULT_ADMIN_MAX_LOSS
    : Math.max(1, Number(raw.configuredMaxLoss || DEFAULT_ADMIN_MAX_LOSS));
  const remainingLossAllowance = Number(
    Math.max(0, configuredMaxLoss - cumulativeLoss - activeOpenStake).toFixed(2)
  );

  const maxConsecutiveLosses = clampInt(raw.maxConsecutiveLosses, 1, 100, MAX_ADMIN_CONSECUTIVE_LOSSES);
  const maxTotalLosses = clampInt(raw.maxTotalLosses, 1, 1000, MAX_ADMIN_TOTAL_LOSSES);
  const maxDailyTrades = clampInt(raw.maxDailyTrades, 1, 10000, MAX_ADMIN_DAILY_TRADES);

  const storedDay = typeof raw.dailyTradeDate === 'string' && raw.dailyTradeDate ? raw.dailyTradeDate : today;
  const dailyTradeDate = storedDay === today ? storedDay : today;
  const dailyTradesCount =
    storedDay === today ? Math.max(0, Math.floor(Number(raw.dailyTradesCount || 0))) : 0;

  let halted = Boolean(raw.halted);
  let haltReason = raw.haltReason ?? null;
  let haltCode = raw.haltCode ?? null;
  if (haltCode === 'DAILY_TRADE_LIMIT' && dailyTradesCount < maxDailyTrades) {
    halted = false;
    haltReason = null;
    haltCode = null;
  }

  const hydrated: AdminRiskState = {
    userId: String(raw.userId || ''),
    email: String(raw.email || fallbackEmail),
    enabled: raw.enabled !== false,
    consecutiveLosses: Math.max(0, Math.floor(Number(raw.consecutiveLosses || 0))),
    maxConsecutiveLosses,
    totalLosses: Math.max(0, Math.floor(Number(raw.totalLosses || 0))),
    maxTotalLosses,
    configuredMaxLoss,
    sessionNetPnl: Number(sessionNetPnl.toFixed(2)),
    cumulativeLoss,
    activeOpenStake,
    remainingLossAllowance,
    halted,
    haltReason,
    haltCode,
    activeMode: raw.activeMode === 'real' ? 'real' : 'demo',
    botRunning: Boolean(raw.botRunning),
    dailyTradeDate,
    dailyTradesCount,
    maxDailyTrades,
    periodStartedAt: Number(raw.periodStartedAt || raw.updatedAt || now),
    periodResetCount: Math.max(0, Math.floor(Number(raw.periodResetCount || 0))),
    riskDefaultsVersion: 2,
    revision: Math.max(0, Math.floor(Number(raw.revision || 0))),
    processedSettlementIds: processedList,
    activeTradeStakes,
    updatedAt: Number(raw.updatedAt || now),
  };

  // Enforce invariants even when hydrating an older or partially persisted state
  if (hydrated.totalLosses >= hydrated.maxTotalLosses) {
    hydrated.halted = true;
    hydrated.botRunning = false;
    hydrated.haltCode = 'MAX_TOTAL_LOSSES';
    hydrated.haltReason =
      hydrated.haltReason ||
      `Maximum ${hydrated.maxTotalLosses} total losing trades reached for this risk-control period. Trading is locked until the risk period is manually reset.`;
  } else if (hydrated.cumulativeLoss >= hydrated.configuredMaxLoss) {
    hydrated.halted = true;
    hydrated.botRunning = false;
    hydrated.haltCode = 'MAX_LOSS_REACHED';
    hydrated.haltReason =
      hydrated.haltReason ||
      `Maximum loss limit reached ($${hydrated.cumulativeLoss.toFixed(2)} / $${hydrated.configuredMaxLoss.toFixed(2)}). Trading halted until the risk period is manually reset.`;
  } else if (hydrated.consecutiveLosses >= hydrated.maxConsecutiveLosses) {
    hydrated.halted = true;
    hydrated.botRunning = false;
    hydrated.haltCode = 'MAX_CONSECUTIVE_LOSSES';
    hydrated.haltReason =
      hydrated.haltReason ||
      `Maximum ${hydrated.maxConsecutiveLosses} consecutive losing trades reached. Automated trading halted until manual restart.`;
  } else if (
    hydrated.dailyTradesCount >= hydrated.maxDailyTrades &&
    Object.keys(hydrated.activeTradeStakes).length === 0
  ) {
    hydrated.halted = true;
    hydrated.botRunning = false;
    hydrated.haltCode = 'DAILY_TRADE_LIMIT';
    hydrated.haltReason =
      hydrated.haltReason ||
      `Daily maximum of ${hydrated.maxDailyTrades} trades reached. Trading resumes tomorrow.`;
  }

  return hydrated;
}

class AdminRiskStore {
  private states: Map<string, AdminRiskState> = new Map();
  private userLocks: Map<string, Promise<void>> = new Map();

  constructor() {
    if (!(process.env.VERCEL && process.env.NODE_ENV !== 'test')) {
      this.loadFromDiskSync();
    }
  }

  private loadFromDiskSync() {
    try {
      if (!fs.existsSync(RISK_STATE_FILE)) return;
      const raw = fs.readFileSync(RISK_STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as AdminRiskFile;
      if (parsed && parsed.states && typeof parsed.states === 'object') {
        Object.entries(parsed.states).forEach(([userId, state]) => {
          if (state && state.userId) {
            this.states.set(userId, recomputeDerivedFields(state));
          }
        });
      }
    } catch {
      console.warn('[AdminRiskStore] Could not read persisted risk state file, starting clean.');
    }
  }

  private saveToDiskSync() {
    if (process.env.VERCEL && process.env.NODE_ENV !== 'test') return;
    try {
      const payload: AdminRiskFile = {
        version: 2,
        states: Object.fromEntries(this.states.entries()),
      };
      const tmp = `${RISK_STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmp, RISK_STATE_FILE);
    } catch (err) {
      console.error('[AdminRiskStore] Failed to persist risk state to disk:', err);
    }
  }

  private async ensureRemoteLoaded(user: { id: string; email: string }): Promise<AdminRiskState> {
    if (process.env.NODE_ENV !== 'test') {
      try {
        if (!(await shouldUseLocalFallback())) {
          const { data, error } = await getSupabaseClient()
            .from('admin_risk_states')
            .select('state,updated_at')
            .eq('user_id', user.id)
            .maybeSingle();
          if (error) throw error;
          if (data?.state) {
            const remote = recomputeDerivedFields(data.state as Partial<AdminRiskState>, user.email);
            const local = this.states.get(user.id);
            const remoteNewer =
              !local ||
              remote.revision > local.revision ||
              (remote.revision === local.revision && Number(remote.updatedAt) >= Number(local.updatedAt));
            if (remoteNewer) {
              this.states.set(user.id, remote);
              this.saveToDiskSync();
            }
          }
        }
      } catch (err) {
        if (isSupabaseTransportError(err)) {
          markSupabaseUnreachable();
        }
      }
    }

    let current = this.states.get(user.id);
    if (!current) {
      current = recomputeDerivedFields(
        {
          userId: user.id,
          email: user.email,
          enabled: true,
          consecutiveLosses: 0,
          maxConsecutiveLosses: MAX_ADMIN_CONSECUTIVE_LOSSES,
          totalLosses: 0,
          maxTotalLosses: MAX_ADMIN_TOTAL_LOSSES,
          configuredMaxLoss: DEFAULT_ADMIN_MAX_LOSS,
          sessionNetPnl: 0,
          activeMode: 'demo',
          botRunning: false,
          dailyTradeDate: getUtcDateString(),
          dailyTradesCount: 0,
          maxDailyTrades: MAX_ADMIN_DAILY_TRADES,
          periodStartedAt: Date.now(),
          periodResetCount: 0,
          riskDefaultsVersion: 2,
          revision: 0,
          processedSettlementIds: [],
          activeTradeStakes: {},
          updatedAt: Date.now(),
        },
        user.email
      );
      this.states.set(user.id, current);
      this.saveToDiskSync();
    } else {
      const dailyChanged = syncDailyTradeWindow(current);
      const pruned = sanitizeActiveReservations(
        current.activeTradeStakes,
        current.processedSettlementIds
      );
      if (pruned.changed) {
        current.activeTradeStakes = pruned.cleaned;
      }
      if (dailyChanged || pruned.changed) {
        const normalized = recomputeDerivedFields(current, user.email);
        this.states.set(user.id, normalized);
        this.saveToDiskSync();
        current = normalized;
      }
    }
    return current;
  }

  private async persistState(state: AdminRiskState): Promise<void> {
    state.updatedAt = Date.now();
    state.revision = (state.revision || 0) + 1;
    const normalized = recomputeDerivedFields(state, state.email);
    this.states.set(normalized.userId, normalized);
    this.saveToDiskSync();

    if (process.env.NODE_ENV === 'test') return;
    try {
      if (await shouldUseLocalFallback()) return;
      const { error } = await getSupabaseClient()
        .from('admin_risk_states')
        .upsert(
          {
            user_id: normalized.userId,
            email: normalized.email,
            state: normalized,
            updated_at: normalized.updatedAt,
          },
          { onConflict: 'user_id' }
        );
      if (error) throw error;
    } catch (err) {
      if (isSupabaseTransportError(err)) {
        markSupabaseUnreachable();
      }
    }
  }

  /**
   * Serializes all mutations for the protected administrator account so concurrent requests
   * cannot interleave or bypass consecutive-loss / total-loss / max-loss checks.
   */
  public async withUserLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.userLocks.get(userId) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current, () => current);
    this.userLocks.set(userId, chained);

    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.userLocks.get(userId) === chained) {
        this.userLocks.delete(userId);
      }
    }
  }

  public reloadFromDiskForTests() {
    this.states.clear();
    this.loadFromDiskSync();
  }

  public async getRiskState(user: { id: string; email: string; role?: string }): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;
    return this.withUserLock(user.id, async () => {
      const state = await this.ensureRemoteLoaded(user);
      return toPublicRiskState(state);
    });
  }

  /**
   * Manual bot restart: clears a 3-consecutive-loss pause if total losses (< 5) and max loss (< limit)
   * remain within bounds. Never clears MAX_TOTAL_LOSSES or MAX_LOSS_REACHED without an authorized period reset.
   */
  public async startManualBotSession(
    user: { id: string; email: string; role?: string },
    params: { maxLoss: number; mode: 'demo' | 'real' }
  ): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;
    const maxLoss = Number(params.maxLoss);
    if (!Number.isFinite(maxLoss) || maxLoss <= 0 || maxLoss > 1000000) {
      throw new RiskSessionError(400, 'INVALID_MAX_LOSS', 'Maximum loss threshold must be a positive dollar amount.');
    }

    return this.withUserLock(user.id, async () => {
      const state = await this.ensureRemoteLoaded(user);
      syncDailyTradeWindow(state);

      if (state.dailyTradesCount >= state.maxDailyTrades || state.haltCode === 'DAILY_TRADE_LIMIT') {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'DAILY_TRADE_LIMIT';
        state.haltReason = `Daily maximum of ${state.maxDailyTrades} trades reached. Trading resumes tomorrow.`;
        await this.persistState(state);
        throw new RiskSessionError(403, 'DAILY_TRADE_LIMIT', state.haltReason, toPublicRiskState(state));
      }

      if (state.totalLosses >= state.maxTotalLosses || state.haltCode === 'MAX_TOTAL_LOSSES') {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'MAX_TOTAL_LOSSES';
        state.haltReason =
          `Maximum ${state.maxTotalLosses} total losing trades reached for this risk-control period. Reset the risk period before restarting.`;
        await this.persistState(state);
        throw new RiskSessionError(403, 'MAX_TOTAL_LOSSES', state.haltReason, toPublicRiskState(state));
      }

      if (state.haltCode === 'MAX_LOSS_REACHED' || state.cumulativeLoss >= state.configuredMaxLoss) {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'MAX_LOSS_REACHED';
        state.haltReason = `Maximum loss limit reached ($${state.cumulativeLoss.toFixed(2)} / $${state.configuredMaxLoss.toFixed(2)}). Reset the risk period before restarting.`;
        await this.persistState(state);
        throw new RiskSessionError(403, 'ADMIN_MAX_LOSS_EXCEEDED', state.haltReason, toPublicRiskState(state));
      }

      const normalizedMaxLoss = Number(maxLoss.toFixed(2));
      const hasPeriodActivity = state.totalLosses > 0 || state.cumulativeLoss > 0 || state.sessionNetPnl !== 0;

      // Within an active loss period, never inflate configuredMaxLoss above the established limit
      const nextMaxLoss = hasPeriodActivity
        ? Math.min(state.configuredMaxLoss, normalizedMaxLoss)
        : normalizedMaxLoss;

      if (state.cumulativeLoss >= nextMaxLoss) {
        state.configuredMaxLoss = nextMaxLoss;
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'MAX_LOSS_REACHED';
        state.haltReason = `Maximum loss limit reached ($${state.cumulativeLoss.toFixed(2)} / $${nextMaxLoss.toFixed(2)}). Reset the risk period before restarting.`;
        await this.persistState(state);
        throw new RiskSessionError(403, 'ADMIN_MAX_LOSS_EXCEEDED', state.haltReason, toPublicRiskState(state));
      }

      state.consecutiveLosses = 0;
      state.configuredMaxLoss = nextMaxLoss;
      state.halted = false;
      state.haltReason = null;
      state.haltCode = null;
      state.botRunning = true;
      state.activeMode = params.mode === 'real' ? 'real' : 'demo';
      await this.persistState(state);
      return toPublicRiskState(this.states.get(user.id)!);
    });
  }

  /**
   * Authorized manual reset of the risk-control period (clears totalLosses, cumulativeLoss, consecutiveLosses, and halts).
   */
  public async resetRiskControlPeriod(
    user: { id: string; email: string; role?: string },
    params?: { maxLoss?: number }
  ): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;

    return this.withUserLock(user.id, async () => {
      const state = await this.ensureRemoteLoaded(user);
      const pruned = sanitizeActiveReservations(
        state.activeTradeStakes,
        state.processedSettlementIds
      );
      if (pruned.changed) {
        state.activeTradeStakes = pruned.cleaned;
        await this.persistState(state);
      }
      if (Object.keys(state.activeTradeStakes).length > 0) {
        throw new RiskSessionError(
          409,
          'ACTIVE_TRADES_PENDING',
          'Cannot reset the risk-control period while open positions are still unsettled.',
          toPublicRiskState(state)
        );
      }

      if (params?.maxLoss !== undefined) {
        const nextMaxLoss = Number(params.maxLoss);
        if (!Number.isFinite(nextMaxLoss) || nextMaxLoss <= 0 || nextMaxLoss > 1000000) {
          throw new RiskSessionError(
            400,
            'INVALID_MAX_LOSS',
            'Maximum loss threshold must be between $1 and $1,000,000.'
          );
        }
        state.configuredMaxLoss = Number(nextMaxLoss.toFixed(2));
      }

      state.consecutiveLosses = 0;
      state.totalLosses = 0;
      state.sessionNetPnl = 0;
      state.cumulativeLoss = 0;
      state.halted = false;
      state.haltReason = null;
      state.haltCode = null;
      state.botRunning = false;
      state.periodStartedAt = Date.now();
      state.periodResetCount = (state.periodResetCount || 0) + 1;
      await this.persistState(state);
      return toPublicRiskState(this.states.get(user.id)!);
    });
  }

  public async stopBotSession(user: { id: string; email: string; role?: string }): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;
    return this.withUserLock(user.id, async () => {
      const state = await this.ensureRemoteLoaded(user);
      state.botRunning = false;
      await this.persistState(state);
      return toPublicRiskState(this.states.get(user.id)!);
    });
  }

  public async syncConfig(
    user: { id: string; email: string; role?: string },
    params: { maxLoss?: number; mode?: 'demo' | 'real' }
  ): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;
    return this.withUserLock(user.id, async () => {
      const state = await this.ensureRemoteLoaded(user);
      if (params.mode === 'demo' || params.mode === 'real') {
        state.activeMode = params.mode;
      }
      // Never allow altering maxLoss to bypass an active halt or inflate allowance once losses exist in this period
      if (!state.halted && params.maxLoss !== undefined) {
        const requestedMaxLoss = Number(params.maxLoss);
        if (Number.isFinite(requestedMaxLoss) && requestedMaxLoss > 0 && requestedMaxLoss <= 1000000) {
          const normalized = Number(requestedMaxLoss.toFixed(2));
          const hasLosses = state.totalLosses > 0 || state.cumulativeLoss > 0;
          state.configuredMaxLoss = hasLosses
            ? Math.min(state.configuredMaxLoss, normalized)
            : normalized;
          if (state.cumulativeLoss >= state.configuredMaxLoss) {
            state.halted = true;
            state.botRunning = false;
            state.haltCode = 'MAX_LOSS_REACHED';
            state.haltReason = `Maximum loss limit reached ($${state.cumulativeLoss.toFixed(2)} / $${state.configuredMaxLoss.toFixed(2)}). Trading halted until the risk period is reset.`;
          }
        }
      }
      await this.persistState(state);
      return toPublicRiskState(this.states.get(user.id)!);
    });
  }

  /**
   * Authoritative Admin Console parameter update: allows the protected administrator
   * to adjust maxConsecutiveLosses, maxTotalLosses, maxDailyTrades, and configuredMaxLoss.
   */
  public async updateGuardParameters(
    user: { id: string; email: string; role?: string },
    params: {
      maxConsecutiveLosses?: number;
      maxTotalLosses?: number;
      maxDailyTrades?: number;
      maxLoss?: number;
    }
  ): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;

    return this.withUserLock(user.id, async () => {
      const state = await this.ensureRemoteLoaded(user);
      syncDailyTradeWindow(state);

      let updatedAny = false;

      if (params.maxConsecutiveLosses !== undefined) {
        const val = Number(params.maxConsecutiveLosses);
        if (!Number.isInteger(val) || val < 1 || val > 100) {
          throw new RiskSessionError(
            400,
            'INVALID_GUARD_PARAMETERS',
            'Max consecutive losses must be a whole number between 1 and 100.'
          );
        }
        state.maxConsecutiveLosses = val;
        updatedAny = true;
      }

      if (params.maxTotalLosses !== undefined) {
        const val = Number(params.maxTotalLosses);
        if (!Number.isInteger(val) || val < 1 || val > 1000) {
          throw new RiskSessionError(
            400,
            'INVALID_GUARD_PARAMETERS',
            'Max period total losses must be a whole number between 1 and 1,000.'
          );
        }
        state.maxTotalLosses = val;
        updatedAny = true;
      }

      if (params.maxDailyTrades !== undefined) {
        const val = Number(params.maxDailyTrades);
        if (!Number.isInteger(val) || val < 1 || val > 10000) {
          throw new RiskSessionError(
            400,
            'INVALID_GUARD_PARAMETERS',
            'Max daily trades must be a whole number between 1 and 10,000.'
          );
        }
        state.maxDailyTrades = val;
        updatedAny = true;
      }

      if (params.maxLoss !== undefined) {
        const val = Number(params.maxLoss);
        if (!Number.isFinite(val) || val < 1 || val > 1000000) {
          throw new RiskSessionError(
            400,
            'INVALID_GUARD_PARAMETERS',
            'Maximum loss limit must be between $1 and $1,000,000.'
          );
        }
        state.configuredMaxLoss = Number(val.toFixed(2));
        updatedAny = true;
      }

      if (!updatedAny) {
        throw new RiskSessionError(
          400,
          'INVALID_GUARD_PARAMETERS',
          'Provide at least one Admin Guard parameter to update.'
        );
      }

      const activeCount = Object.keys(state.activeTradeStakes).length;
      if (state.totalLosses >= state.maxTotalLosses) {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'MAX_TOTAL_LOSSES';
        state.haltReason = `Maximum ${state.maxTotalLosses} total losing trades reached for this risk-control period. Trading locked until the risk period is manually reset.`;
      } else if (state.cumulativeLoss >= state.configuredMaxLoss) {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'MAX_LOSS_REACHED';
        state.haltReason = `Maximum loss limit reached ($${state.cumulativeLoss.toFixed(2)} / $${state.configuredMaxLoss.toFixed(2)}). Trading halted until the risk period is manually reset.`;
      } else if (state.consecutiveLosses >= state.maxConsecutiveLosses) {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'MAX_CONSECUTIVE_LOSSES';
        state.haltReason = `Maximum ${state.maxConsecutiveLosses} consecutive losing trades reached. Automated trading halted until manual restart.`;
      } else if (state.dailyTradesCount >= state.maxDailyTrades && activeCount === 0) {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'DAILY_TRADE_LIMIT';
        state.haltReason = `Daily maximum of ${state.maxDailyTrades} trades reached. Trading resumes tomorrow.`;
      } else {
        state.halted = false;
        state.haltCode = null;
        state.haltReason = null;
      }

      await this.persistState(state);
      return toPublicRiskState(this.states.get(user.id)!);
    });
  }

  /**
   * Authoritative pre-trade gate. Must be called inside withUserLock(user.id) by backend route.
   */
  public async validateAndReserveTradeLocked(
    user: { id: string; email: string; role?: string },
    trade: { id: string; stake: number; botId?: string },
    mode: 'demo' | 'real'
  ): Promise<
    | { allowed: true; riskState: PublicAdminRiskState | null }
    | { allowed: false; status: 400 | 403 | 409; code: string; error: string; riskState: PublicAdminRiskState }
  > {
    if (!isProtectedAdminUser(user)) {
      return { allowed: true, riskState: null };
    }

    const state = await this.ensureRemoteLoaded(user);
    syncDailyTradeWindow(state);
    state.activeMode = mode === 'real' ? 'real' : 'demo';

    const stake = Number(trade.stake);
    if (!Number.isFinite(stake) || stake <= 0) {
      return {
        allowed: false,
        status: 400,
        code: 'INVALID_STAKE',
        error: 'Trade stake must be a positive number.',
        riskState: toPublicRiskState(state),
      };
    }

    if (state.activeTradeStakes[trade.id] || state.processedSettlementIds.includes(trade.id)) {
      return {
        allowed: false,
        status: 409,
        code: 'DUPLICATE_TRADE',
        error: 'Duplicate trade execution blocked.',
        riskState: toPublicRiskState(state),
      };
    }

    if (state.totalLosses >= state.maxTotalLosses) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'MAX_TOTAL_LOSSES';
      state.haltReason =
        `Maximum ${state.maxTotalLosses} total losing trades reached for this risk-control period. Trading locked until the risk period is manually reset.`;
      await this.persistState(state);
      return {
        allowed: false,
        status: 403,
        code: 'MAX_TOTAL_LOSSES',
        error: state.haltReason,
        riskState: toPublicRiskState(this.states.get(user.id)!),
      };
    }

    if (state.halted) {
      return {
        allowed: false,
        status: 403,
        code:
          state.haltCode === 'MAX_LOSS_REACHED'
            ? 'ADMIN_MAX_LOSS_EXCEEDED'
            : state.haltCode === 'DAILY_TRADE_LIMIT'
              ? 'DAILY_TRADE_LIMIT'
              : 'ADMIN_RISK_HALTED',
        error:
          state.haltReason ||
          'Administrator risk protection has halted trading. Manual intervention is required to continue.',
        riskState: toPublicRiskState(state),
      };
    }

    if (state.dailyTradesCount >= state.maxDailyTrades) {
      const hasOpen = Object.keys(state.activeTradeStakes).length > 0;
      const limitMessage = `Daily maximum of ${state.maxDailyTrades} trades reached. Trading resumes tomorrow.`;
      if (!hasOpen) {
        state.halted = true;
        state.botRunning = false;
        state.haltCode = 'DAILY_TRADE_LIMIT';
        state.haltReason = limitMessage;
        await this.persistState(state);
      }
      return {
        allowed: false,
        status: 403,
        code: 'DAILY_TRADE_LIMIT',
        error: limitMessage,
        riskState: toPublicRiskState(this.states.get(user.id) || state),
      };
    }

    if (state.consecutiveLosses >= state.maxConsecutiveLosses) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'MAX_CONSECUTIVE_LOSSES';
      state.haltReason =
        `Maximum ${state.maxConsecutiveLosses} consecutive losing trades reached. Automated trading halted until manual restart.`;
      await this.persistState(state);
      return {
        allowed: false,
        status: 403,
        code: 'ADMIN_RISK_HALTED',
        error: state.haltReason,
        riskState: toPublicRiskState(this.states.get(user.id)!),
      };
    }

    const activeCount = Object.keys(state.activeTradeStakes).length;
    if (state.totalLosses + activeCount >= state.maxTotalLosses) {
      return {
        allowed: false,
        status: 409,
        code: 'CONCURRENT_LOSS_CAP',
        error:
          `Concurrent trade blocked: open position could exceed the maximum ${state.maxTotalLosses} total losing trades limit for this period.`,
        riskState: toPublicRiskState(state),
      };
    }

    if (state.consecutiveLosses + activeCount >= state.maxConsecutiveLosses) {
      return {
        allowed: false,
        status: 409,
        code: 'CONCURRENT_LOSS_CAP',
        error:
          `Concurrent trade blocked: open position could exceed the maximum ${state.maxConsecutiveLosses} consecutive losing trades limit.`,
        riskState: toPublicRiskState(state),
      };
    }

    const computed = recomputeDerivedFields(state, user.email);
    state.activeOpenStake = computed.activeOpenStake;
    state.remainingLossAllowance = computed.remainingLossAllowance;

    if (state.cumulativeLoss >= state.configuredMaxLoss) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'MAX_LOSS_REACHED';
      state.haltReason = `Maximum loss limit reached ($${state.cumulativeLoss.toFixed(2)} / $${state.configuredMaxLoss.toFixed(2)}). Trading halted until the risk period is manually reset.`;
      await this.persistState(state);
      return {
        allowed: false,
        status: 403,
        code: 'ADMIN_MAX_LOSS_EXCEEDED',
        error: state.haltReason,
        riskState: toPublicRiskState(this.states.get(user.id)!),
      };
    }

    if (stake > state.remainingLossAllowance) {
      return {
        allowed: false,
        status: 403,
        code: 'ADMIN_MAX_LOSS_EXCEEDED',
        error: `Trade blocked: stake ($${stake.toFixed(2)}) exceeds remaining max loss allowance ($${state.remainingLossAllowance.toFixed(2)}).`,
        riskState: toPublicRiskState(state),
      };
    }

    state.activeTradeStakes[trade.id] = {
      stake,
      mode,
      isBot: Boolean(trade.botId),
      reservedAt: Date.now(),
    };
    state.dailyTradeDate = getUtcDateString();
    state.dailyTradesCount += 1;
    await this.persistState(state);
    return { allowed: true, riskState: toPublicRiskState(this.states.get(user.id)!) };
  }

  public async releaseReservedTradeLocked(
    user: { id: string; email: string; role?: string },
    tradeId: string
  ): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;
    const state = await this.ensureRemoteLoaded(user);
    if (state.activeTradeStakes[tradeId]) {
      const reservedAtDay = getUtcDateString(state.activeTradeStakes[tradeId].reservedAt || Date.now());
      delete state.activeTradeStakes[tradeId];
      if (state.dailyTradeDate === reservedAtDay) {
        state.dailyTradesCount = Math.max(0, state.dailyTradesCount - 1);
      }
      if (state.haltCode === 'DAILY_TRADE_LIMIT' && state.dailyTradesCount < state.maxDailyTrades) {
        state.halted = false;
        state.haltCode = null;
        state.haltReason = null;
      }
      await this.persistState(state);
    }
    return toPublicRiskState(this.states.get(user.id)!);
  }

  /**
   * Authoritative settlement accounting. Ensures a settled trade increments/resets counters once.
   */
  public async recordTradeSettlementLocked(
    user: { id: string; email: string; role?: string },
    tradeId: string,
    settlement: { status: 'won' | 'lost'; profitLoss: number }
  ): Promise<PublicAdminRiskState | null> {
    if (!isProtectedAdminUser(user)) return null;

    const state = await this.ensureRemoteLoaded(user);
    syncDailyTradeWindow(state);

    if (state.processedSettlementIds.includes(tradeId)) {
      return toPublicRiskState(state);
    }

    delete state.activeTradeStakes[tradeId];
    state.processedSettlementIds.push(tradeId);
    if (state.processedSettlementIds.length > MAX_PROCESSED_IDS) {
      state.processedSettlementIds.splice(0, state.processedSettlementIds.length - MAX_PROCESSED_IDS);
    }

    const pnlDelta = Number(settlement.profitLoss || 0);
    state.sessionNetPnl = Number((state.sessionNetPnl + pnlDelta).toFixed(2));
    state.cumulativeLoss = Number(Math.max(0, -state.sessionNetPnl).toFixed(2));

    if (settlement.status === 'won') {
      state.consecutiveLosses = 0;
    } else if (settlement.status === 'lost') {
      state.consecutiveLosses += 1;
      state.totalLosses += 1;
    }

    if (state.totalLosses >= state.maxTotalLosses) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'MAX_TOTAL_LOSSES';
      state.haltReason =
        `Maximum ${state.maxTotalLosses} total losing trades reached for this risk-control period. Trading locked until the risk period is manually reset.`;
    } else if (state.consecutiveLosses >= state.maxConsecutiveLosses) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'MAX_CONSECUTIVE_LOSSES';
      state.haltReason =
        `Maximum ${state.maxConsecutiveLosses} consecutive losing trades reached. Automated trading halted until manual restart.`;
    } else if (state.cumulativeLoss >= state.configuredMaxLoss) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'MAX_LOSS_REACHED';
      state.haltReason = `Maximum loss limit reached ($${state.cumulativeLoss.toFixed(2)} / $${state.configuredMaxLoss.toFixed(2)}). Trading halted until the risk period is manually reset.`;
    } else if (
      state.dailyTradesCount >= state.maxDailyTrades &&
      Object.keys(state.activeTradeStakes).length === 0
    ) {
      state.halted = true;
      state.botRunning = false;
      state.haltCode = 'DAILY_TRADE_LIMIT';
      state.haltReason = `Daily maximum of ${state.maxDailyTrades} trades reached. Trading resumes tomorrow.`;
    }

    await this.persistState(state);
    return toPublicRiskState(this.states.get(user.id)!);
  }
}

export const adminRiskStore = new AdminRiskStore();
