import { getServerRevision, setServerRevision, getPendingSyncOperations, getOrCreateClientId, recoverAbandonedInFlightOperations } from "./queue";
import { syncPendingOperations, fetchRemoteChanges, fetchBootstrap } from "./client";
import { applyRemoteChanges, applyBootstrapChanges } from "./apply";
import { db } from "@/src/lib/database/db";
import { setupSyncHooks } from "@/src/lib/database/sync-hooks";
import { runLegacyBackfill } from "./migrate";

let syncInProgress = false;
let syncPromise: Promise<void> | null = null;
let pendingSettingsConflictSuccessorRowIds: number[] = [];
let terminalReconciliationDeferred = false;
let periodicTimer: any = null;
let lastSyncAt = 0;

export type SyncState = "idle" | "syncing" | "synced" | "offline" | "error";

let currentState: SyncState = "idle";
const listeners: Set<(s: SyncState) => void> = new Set();

function setState(s: SyncState) {
  currentState = s;
  for (const l of listeners) l(s);
}

export function subscribeSyncState(cb: (s: SyncState) => void): () => void {
  listeners.add(cb);
  cb(currentState);
  return () => listeners.delete(cb);
}

export function getSyncState(): SyncState {
  return currentState;
}

export async function getPendingSyncCount(): Promise<number> {
  const ops = await getPendingSyncOperations();
  return ops.length;
}

export async function getCurrentServerRevision(): Promise<number> {
  return getServerRevision();
}

export async function getLastSuccessfulSync(): Promise<number | undefined> {
  const rec = await db.syncMeta.get("lastSuccessfulSyncAt");
  return rec?.value as number | undefined;
}

async function pushPhase(): Promise<void> {
  pendingSettingsConflictSuccessorRowIds = [];
  terminalReconciliationDeferred = false;
  const pending = await getPendingSyncOperations();
  if (pending.length === 0) return;
  console.log(`[sync] pushing ${pending.length} operations`);
  setState("syncing");
  try {
    const pushResult = await syncPendingOperations();
    if (Array.isArray(pushResult.settingsConflictSuccessorRowIds)) {
      pendingSettingsConflictSuccessorRowIds = pushResult.settingsConflictSuccessorRowIds.slice();
    }
    terminalReconciliationDeferred = pushResult.reconciliationDeferred === true;
    console.log(`[sync] push completed`);
  } catch (e) {
    console.warn(`[sync] push failed`, e);
    pendingSettingsConflictSuccessorRowIds = [];
    terminalReconciliationDeferred = false;
    // Keep pending, will retry later
    throw e;
  }
}

async function pullPhase(): Promise<boolean> {
  let after = await getServerRevision();
  let pullOk = true;
  if (after === 0) {
    // Chunked snapshot migration first (bounded memory, resumable). Any
    // transport failure falls back to the legacy full bootstrap below —
    // already-applied entity pages are pending-protected, so fallback
    // converges without data loss.
    let migrated: number | null = null;
    try {
      const { runSnapshotMigration } = await import("./snapshot-migration");
      migrated = await runSnapshotMigration();
      after = migrated;
      pullOk = true;
      console.log(`[sync] snapshot migration applied, now at ${after}`);
    } catch (e) {
      console.warn(`[sync] snapshot migration failed, falling back to bootstrap`, e);
      pullOk = false;
    }
    if (migrated === null) {
    try {
      const bootstrap = await fetchBootstrap();
      // New snapshot format — always reconcile, even if empty (canonical empty)
      if ((bootstrap as any).snapshot) {
        const snap = (bootstrap as any).snapshot as Record<string, any[]>;
        const count = Object.values(snap).reduce((acc: number, arr: any) => acc + (Array.isArray(arr) ? arr.length : 0), 0);
        console.log(`[sync] bootstrap snapshot ${count} records at rev ${bootstrap.currentRevision}`);
        const { applySnapshot } = await import("./apply");
        await applySnapshot(snap, bootstrap.currentRevision);
        after = bootstrap.currentRevision;
        pullOk = true;
        console.log(`[sync] bootstrap snapshot applied, now at ${after}`);
      } else if ((bootstrap as any).changes) {
        // Legacy fallback — also always reconcile
        const ch = (bootstrap as any).changes as any[];
        console.log(`[sync] bootstrap ${ch.length} changes at rev ${bootstrap.currentRevision}`);
        await applyBootstrapChanges(ch, bootstrap.currentRevision);
        after = bootstrap.currentRevision;
        pullOk = true;
        console.log(`[sync] bootstrap applied, now at ${after}`);
      }
    } catch (e) {
      console.warn(`[sync] bootstrap failed`, e);
      pullOk = false;
    }
    }
  }

  let hasMore = true;
  let totalPulled = 0;
  while (hasMore) {
    try {
      const res = await fetchRemoteChanges(after, 200);
      if ((res as any).resyncRequired) {
        // Server pruned history below our cursor — incremental catch-up
        // would skip revisions. Re-migrate from scratch (pending locals are
        // fence-protected), then continue the changes loop from the new base.
        console.warn(`[sync] server requested resync (cursor ${after} predates retained history)`);
        const { runSnapshotMigration } = await import("./snapshot-migration");
        after = await runSnapshotMigration();
        await setServerRevision(after);
        continue;
      }
      if (res.changes.length === 0) {
        // No new changes
        if (res.currentRevision !== after) {
          await setServerRevision(res.currentRevision);
        }
        hasMore = false;
        break;
      }
      // Filter out changes that originated from this client (optional, but we still apply to ensure convergence)
      // We apply all to guarantee canonical state
      console.log(`[sync] pulled revisions ${after} -> ${res.nextRevision} (${res.changes.length})`);
      await applyRemoteChanges(res.changes);
      totalPulled += res.changes.length;
      after = res.nextRevision;
      hasMore = res.hasMore;
      if (hasMore) continue;
      // Ensure cursor matches currentRevision
      if (res.currentRevision > after) {
        // Another pull needed if more changes arrived
        const check = await fetchRemoteChanges(after, 200);
        if (check.changes.length > 0) {
          hasMore = true;
          continue;
        }
        // PBS-BUG-014: empty probe means no further changes exist, so converge the
        // cursor to the authoritative revision now instead of re-fetching from the
        // old cursor on the next cycle. Monotonic only: never move backwards.
        // (Non-empty probes must NOT persist here — those revisions still have to
        // be applied through the normal loop above.)
        if (check.currentRevision > after) {
          await setServerRevision(check.currentRevision);
          after = check.currentRevision;
        }
      }
      hasMore = false;
    } catch (e) {
      console.warn(`[sync] pull failed at ${after}`, e);
      pullOk = false;
      throw e;
    }
  }
  if (totalPulled > 0) console.log(`[sync] pull completed, total ${totalPulled}, now at ${after}`);
  return pullOk;
}

let cachedTabOwnerId: string | null = null;
export function getTabOwnerId(): string {
  if (cachedTabOwnerId) return cachedTabOwnerId;
  try {
    if (typeof sessionStorage !== "undefined") {
      const stored = sessionStorage.getItem("hsh-tab-owner");
      if (stored) { cachedTabOwnerId = stored; return stored; }
      const gen = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
        ? crypto.randomUUID()
        : (Math.random().toString(36).slice(2) + Date.now().toString(36));
      sessionStorage.setItem("hsh-tab-owner", gen);
      cachedTabOwnerId = gen;
      return gen;
    }
  } catch {}
  try {
    // fallback to generateId if available dynamically
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { generateId: genFn } = require("@/src/lib/id");
    cachedTabOwnerId = genFn();
  } catch {
    cachedTabOwnerId = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
      ? `tab-${crypto.randomUUID()}`
      : `tab-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  }
  return cachedTabOwnerId!;
}
export function __resetTabOwnerForTest(): void { cachedTabOwnerId = null; try{ sessionStorage?.removeItem("hsh-tab-owner"); }catch{} }

export const FALLBACK_LEASE_KEY = "syncLease";
export const FALLBACK_TTL = 30000;
export const FALLBACK_HEARTBEAT = 10000;

export interface FallbackLease { ownerId: string; expiresAt: number; }

export async function getFallbackLease(): Promise<FallbackLease | null> {
  const rec = await db.syncMeta.get(FALLBACK_LEASE_KEY);
  if (!rec?.value || typeof rec.value !== "object") {
    // legacy numeric expiry -> treat as expired owner unknown
    if (typeof rec?.value === "number") return null;
    return null;
  }
  const v: any = rec.value;
  if (typeof v.ownerId === "string" && typeof v.expiresAt === "number") return v as FallbackLease;
  return null;
}

export async function tryAcquireFallbackLease(ownerId: string): Promise<boolean> {
  const now = Date.now();
  let acquired = false;
  try {
    await db.transaction("rw", db.syncMeta, async () => {
      const rec = await db.syncMeta.get(FALLBACK_LEASE_KEY);
      const cur: any = rec?.value;
      let expiresAt: number | undefined;
      let curOwner: string | undefined;
      if (cur && typeof cur === "object" && typeof cur.expiresAt === "number") { expiresAt = cur.expiresAt; curOwner = cur.ownerId; }
      else if (typeof cur === "number") { expiresAt = cur; }
      if (!expiresAt || expiresAt < now || curOwner === ownerId) {
        await db.syncMeta.put({ key: FALLBACK_LEASE_KEY, value: { ownerId, expiresAt: now + FALLBACK_TTL } });
        acquired = true;
      }
    });
  } catch {}
  return acquired;
}

export async function renewFallbackLease(ownerId: string): Promise<boolean> {
  const now = Date.now();
  let renewed = false;
  try {
    await db.transaction("rw", db.syncMeta, async () => {
      const rec = await db.syncMeta.get(FALLBACK_LEASE_KEY);
      const cur: any = rec?.value;
      if (!cur || typeof cur !== "object" || cur.ownerId !== ownerId) return;
      // only renew if still owner
      await db.syncMeta.put({ key: FALLBACK_LEASE_KEY, value: { ownerId, expiresAt: now + FALLBACK_TTL } });
      renewed = true;
    });
  } catch {}
  return renewed;
}

export async function releaseFallbackLease(ownerId: string): Promise<boolean> {
  let released = false;
  try {
    await db.transaction("rw", db.syncMeta, async () => {
      const rec = await db.syncMeta.get(FALLBACK_LEASE_KEY);
      const cur: any = rec?.value;
      if (!cur) return;
      // Legacy numeric lease: treat as not owned by anyone, allow release only if caller expects numeric? But spec says owner-safe, so don't delete numeric leases unless expired? For safety, if legacy numeric, we delete but not owner-safe.
      if (typeof cur === "number") {
        // numeric legacy: allow deletion only if expired
        if (cur < Date.now()) { await db.syncMeta.delete(FALLBACK_LEASE_KEY); released = true; }
        return;
      }
      if (typeof cur === "object" && cur.ownerId === ownerId) {
        await db.syncMeta.delete(FALLBACK_LEASE_KEY);
        released = true;
      }
    });
  } catch {}
  return released;
}

async function withCrossTabLock(task: () => Promise<void>): Promise<boolean> {
  // Prefer navigator.locks if available (automatically released on crash/tab close)
  const nav: any = typeof navigator !== "undefined" ? (navigator as any) : undefined;
  if (nav?.locks?.request) {
    // PBS-BUG-012: non-blocking acquisition mirroring the fallback lease below.
    // ifAvailable:true => callback receives null when another tab holds the lock;
    // that tab's work is authoritative, so skip immediately (return false) instead
    // of queueing behind its full push/pull cycle. Never steal; never fall through
    // to the fallback lease when Web Locks is supported (two systems must not both
    // authorize concurrent sync). Task errors propagate exactly as before.
    const acquired = await nav.locks.request(
      "hebrih-hsh-sync",
      { ifAvailable: true },
      async (lock: unknown) => {
        if (!lock) return false;
        await task();
        return true;
      },
    );
    return acquired === true;
  }
  // Fallback: IndexedDB lease via syncMeta with owner + heartbeat (crash-safe via TTL)
  const ownerId = getTabOwnerId();
  const acquired = await tryAcquireFallbackLease(ownerId);
  if (!acquired) {
    console.log("[sync] cross-tab lease held, skipping sync");
    return false;
  }
  let heartbeat: any = null;
  try {
    heartbeat = setInterval(async () => {
      const ok = await renewFallbackLease(ownerId);
      if (!ok) {
        console.warn("[sync] fallback lease heartbeat failed, lost ownership");
        if (heartbeat) clearInterval(heartbeat);
      }
    }, FALLBACK_HEARTBEAT);
    await task();
    return true;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    await releaseFallbackLease(ownerId);
  }
}

export async function syncCycle(): Promise<void> {
  if (syncInProgress && syncPromise) return syncPromise;
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    setState("offline");
    console.log(`[sync] offline — deferred`);
    return;
  }
  // NOTE: no localStorage session gate here. /api/sync carries no backend
  // auth (client-controlled hints prove nothing), so gating on
  // rvb_has_session only suppressed legitimate HSH sync for users who
  // never log into RVB. Authorization hardening belongs server-side.
  syncInProgress = true;
  setState("syncing");
  const promise = (async () => {
    try {
      const doSync = async () => {
        // One-time legacy backfill for pre-sync data
        try {
          await runLegacyBackfill();
        } catch (e) {
          console.warn("[sync] legacy backfill failed", e);
        }
        // Recover abandoned in_flight only while owning exclusive lock (safe per RECOVERY-DESIGN-NOTES)
        try {
          const recovered = await recoverAbandonedInFlightOperations();
          if (recovered > 0) console.log(`[sync] recovered ${recovered} abandoned in_flight operations`);
        } catch (e) {
          console.warn("[sync] abandoned in_flight recovery failed", e);
        }
        // Push first
        await pushPhase();
        // Then pull
        const pullCompleted = await pullPhase();
        // Rebase captured settings-conflict successors only after a successful pull.
        const successorIds = pendingSettingsConflictSuccessorRowIds.splice(0);
        if (pullCompleted && successorIds.length > 0) {
          try {
            const { getServerRevision } = await import("./queue");
            const rev = await getServerRevision().catch(() => 0);
            if (rev > 0) {
              for (const rowId of successorIds) {
                try {
                  const row: any = await db.syncOperations.get(rowId);
                  if (!row || row.synced) continue;
                  const st = (row as any).status;
                  if (st === "terminal" || st === "in_flight") continue;
                  if (typeof row.baseRevision === "number" && row.baseRevision > rev) continue;
                  await db.syncOperations.update(rowId, { baseRevision: rev } as any);
                } catch {}
              }
            }
          } catch {}
        }
        if (!pullCompleted || terminalReconciliationDeferred) {
          pendingSettingsConflictSuccessorRowIds = [];
          terminalReconciliationDeferred = false;
          setState("error");
          return;
        }
        terminalReconciliationDeferred = false;
        const remainingPending = await getPendingSyncCount();
        if (remainingPending > 0) {
          // A conflict rebase may have produced a fresh successor after push.
          // Do not announce a fully synchronized state until a later push drains it.
          setState("syncing");
          triggerSync();
          return;
        }
        lastSyncAt = Date.now();
        await db.syncMeta.put({ key: "lastSuccessfulSyncAt", value: lastSyncAt });
        setState("synced");
        console.log(`[sync] completed at revision ${await getServerRevision()}`);
      };
      const executed = await withCrossTabLock(doSync);
      if (!executed) {
        // Fallback lease was held by another tab — skip without error
        if (currentState === "syncing") {
          const last = await db.syncMeta.get("lastSuccessfulSyncAt");
          if (last) setState("synced");
          else setState("idle");
        }
      }
    } catch (e) {
      setState("error");
      console.warn(`[sync] cycle failed`, e);
      pendingSettingsConflictSuccessorRowIds = [];
      terminalReconciliationDeferred = false;
    } finally {
      syncInProgress = false;
      syncPromise = null;
    }
  })();
  syncPromise = promise;
  return promise;
}

// PBS-BUG-013: single debounce handle for local-mutation triggers (see triggerSync).
let triggerSyncTimer: ReturnType<typeof setTimeout> | null = null;

export function triggerSync(): void {
  // PBS-BUG-013: trailing-edge debounce for local-mutation triggers. A burst of
  // rapid mutations must settle into ONE deferred attempt 500ms after the final
  // trigger — not one timer per trigger. Running-cycle dedup stays solely with
  // syncInProgress/syncPromise below; this handle covers only waiting timers.
  if (triggerSyncTimer !== null) {
    clearTimeout(triggerSyncTimer);
  }
  triggerSyncTimer = setTimeout(() => {
    // Clear BEFORE invoking syncCycle so a mutation arriving during a running
    // cycle can schedule the next deferred attempt.
    triggerSyncTimer = null;
    syncCycle().catch(() => {});
  }, 500);
}

let hooksSetup = false;
let managerStarted = false;
let managerCleanup: (() => void) | null = null;

export function startSyncManager(): () => void {
  if (managerStarted && managerCleanup) return managerCleanup;
  managerStarted = true;
  if (!hooksSetup) {
    try {
      setupSyncHooks();
      hooksSetup = true;
    } catch (e) {
      console.warn("[sync] setup hooks failed", e);
    }
  }
  // Ensure clientId exists
  getOrCreateClientId().catch(() => {});

  // Startup sync after short delay to allow UI to load from IndexedDB
  setTimeout(() => {
    syncCycle().catch(() => {});
  }, 1500);

  // Online event
  const onOnline = () => {
    console.log(`[sync] online event`);
    syncCycle().catch(() => {});
  };
  const onFocus = () => {
    // Optionally sync on focus if enough time passed
    const now = Date.now();
    if (now - lastSyncAt > 10000) {
      syncCycle().catch(() => {});
    }
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") onFocus();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
  }

  // Periodic while online ~20s
  periodicTimer = setInterval(() => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    syncCycle().catch(() => {});
  }, 20000);

  managerCleanup = () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    }
    if (periodicTimer) clearInterval(periodicTimer);
    managerStarted = false;
    managerCleanup = null;
  };
  return managerCleanup;
}

// For manual testing
export async function forceSync(): Promise<void> {
  return syncCycle();
}
