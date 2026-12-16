import { db } from "@/src/lib/database/db";
import { setServerRevision, getServerRevision } from "./queue";
import { runAsRemote } from "@/src/lib/database/sync-hooks";
import { isValidNavigationStyleValue, publishSettings, DEFAULT_SETTINGS } from "@/src/lib/settings";
import { getAllSyncTables, getTableForSyncEntity, SYNC_ENTITIES } from "./tables";

export interface SyncChange {
  revision: number;
  entity: string;
  entityId: string;
  operation: "create" | "update" | "delete";
  payload?: unknown;
  changedAt?: string | Date;
  sourceClientId?: string;
  operationId?: string;
}

function getTable(entity: string): any {
  return getTableForSyncEntity(entity);
}

// The settings row carries the single canonical navigationStyle. Remote
// payloads written by older bundles (or any writer that never set the field)
// carry no valid value; storing them verbatim would erase the local
// canonical choice, and the next navigation/mount would resolve "floating"
// (isValidNavigationStyleValue distinguishes absent/invalid from a choice).
// Preserve a valid local value when the remote payload has none. A valid
// remote value always wins (genuine newer revision, cross-device roaming).
type SettingsLike = {
  navigationStyle?: unknown;
  rvbNavigationStyle?: unknown;
};

export async function preserveSettingsNavigation(
  entity: string,
  entityId: string,
  toStore: SettingsLike & Record<string, unknown>,
  read: (id: string) => Promise<unknown>,
): Promise<void> {
  if (entity !== "settings") return;
  if (!isValidNavigationStyleValue(toStore.navigationStyle)) {
    try {
      const local = (await read(entityId)) as SettingsLike | null | undefined;
      if (isValidNavigationStyleValue(local?.navigationStyle)) {
        toStore.navigationStyle = local.navigationStyle;
      }
    } catch {}
  }
  if (isValidNavigationStyleValue(toStore.navigationStyle)) {
    // Canonical value established: drop the obsolete row field going forward.
    delete toStore.rvbNavigationStyle;
  }
  // Both invalid: leave the payload untouched so the canonical loader can
  // still migrate a legacy field on next mount.
}

function isValidLanguageValue(v: unknown): v is "en" | "fr" | "ar" {
  return v === "en" || v === "fr" || v === "ar";
}

function isValidEntityRevision(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

const SETTINGS_SYNC_METADATA = new Set(["id", "syncStatus", "serverRevision", "lastSyncedAt", "createdAt", "updatedAt"]);

function comparableSettings(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (!SETTINGS_SYNC_METADATA.has(key) && key !== "rvbNavigationStyle") out[key] = field;
  }
  return out;
}

function equalSettingsValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/**
 * Merge a remote settings document into one unsent local intent without
 * overwriting fields changed locally since its captured base. Claimed or legacy
 * operations without a merge base remain protected and are left for conflict
 * reconciliation; no ordering is inferred for them.
 */
async function mergeRemoteIntoPendingSettings(table: any, remote: any, authoritativeRevision?: number): Promise<boolean> {
  const remoteRevision = isValidEntityRevision(authoritativeRevision)
    ? authoritativeRevision
    : remote && isValidEntityRevision(remote.serverRevision)
      ? remote.serverRevision
      : 0;
  if (!remoteRevision) return false;
  const local: any = await table.get("settings");
  if (!local) return false;
  const localRevision = isValidEntityRevision(local.serverRevision) ? local.serverRevision : 0;
  if (localRevision > remoteRevision) return false;

  const allOps = await db.syncOperations.toArray();
  const active = allOps
    .filter((op: any) => op.entity === "settings" && op.entityId === "settings" && !op.synced && op.status !== "terminal")
    .sort((a: any, b: any) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  if (active.length !== 1) return false;
  const operation: any = active[0];
  if (operation.status === "in_flight" || operation.status === "retrying") return false;
  if (operation.status !== "pending" && operation.status !== undefined && operation.status !== null) return false;
  if (!operation.basePayload || typeof operation.basePayload !== "object") return false;

  const serverBase = comparableSettings(remote);
  const localBase = comparableSettings(operation.basePayload);
  const localIntent = comparableSettings(operation.payload);
  const merged = { ...serverBase };
  for (const [key, value] of Object.entries(localIntent)) {
    if (!equalSettingsValue(value, localBase[key])) merged[key] = value;
  }
  const next = {
    ...serverBase,
    ...merged,
    id: "settings",
    syncStatus: "pending",
    lastSyncedAt: local.lastSyncedAt,
    serverRevision: remoteRevision,
  };
  await table.put(next);
  await db.syncOperations.update(operation.id!, {
    payload: next,
    basePayload: serverBase,
    baseRevision: remoteRevision,
  } as any);
  return true;
}

function preserveNewerSettingsWhenSnapshotOmitsRow(local: any, snapshotWatermark: unknown): boolean {
  if (!isValidEntityRevision(local?.serverRevision)) return false;
  if (typeof snapshotWatermark !== "number" || !Number.isSafeInteger(snapshotWatermark) || snapshotWatermark < 0) {
    return true;
  }
  return local.serverRevision > snapshotWatermark;
}

/**
 * Notify the app after a remote settings row was accepted into Dexie.
 * The row is already canonical at this point (pending local intent was
 * fenced above; a valid remote value always wins as a genuine newer
 * revision). Previously the row landed silently, so shells kept rendering
 * the previous language until reload/navigation. This ONLY publishes the
 * accepted canonical value through the existing event channels — it never
 * re-decides precedence and never writes Dexie (no sync-loop risk:
 * subscribers read, they don't save).
 */
async function notifyCanonicalSettingsIfApplied(changes: Array<{ entity: string; operation: string }>): Promise<void> {
  const touched = changes.some((c) => c.entity === "settings");
  if (!touched) return;
  const table = getTable("settings");
  if (!table) return;

  let stored: any;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      stored = await table.get("settings");
      break;
    } catch (error) {
      if (attempt === 1) {
        console.error("[sync] failed to read accepted settings for publication", error);
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  if (!stored || typeof stored !== "object") {
    publishSettings(DEFAULT_SETTINGS);
    return;
  }

  const canonical: any = {
    ...DEFAULT_SETTINGS,
    ...(stored as object),
    expenseTypes: (stored as any).expenseTypes ?? [],
  };
  if (!isValidLanguageValue(canonical.language)) canonical.language = "en";
  publishSettings(canonical);
}

export async function applyRemoteChange(change: SyncChange): Promise<void> {
  const table = getTable(change.entity);
  if (!table) {
    console.warn(`[sync] unknown entity ${change.entity} for revision ${change.revision}`);
    return;
  }
  const id = change.entityId;
  if (change.operation === "delete") {
    await runAsRemote(async () => {
      await table.delete(id);
    });
    return;
  }
  const payload: any = change.payload;
  if (!payload || typeof payload !== "object") {
    console.warn(`[sync] missing payload for ${change.entity} ${id} rev ${change.revision}`);
    return;
  }
  const toStore = {
    ...payload,
    id,
    syncStatus: "synced",
    lastSyncedAt: Date.now(),
    serverRevision: change.revision,
  };
  await preserveSettingsNavigation(change.entity, id, toStore, (key) => table.get(key));
  await runAsRemote(async () => {
    await table.put(toStore);
  });
}

function emitDbSyncEvent(changes: SyncChange[]) {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent("hebrih-db-synced", { detail: { changes } }));
  } catch {}
}

export async function applyRemoteChanges(changes: SyncChange[]): Promise<void> {
  if (changes.length === 0) return;
  // Ensure sorted by revision
  const sorted = [...changes].sort((a, b) => a.revision - b.revision);
  const maxRevision = sorted[sorted.length - 1].revision;
  const currentBefore = await getServerRevision();
  // Filter out already applied? The caller ensures after cursor, but double-check
  const toApply = sorted.filter((c) => c.revision > currentBefore);
  if (toApply.length === 0) return;

  const syncTables = getAllSyncTables();
  // Deduplicate to avoid Dexie duplicate-table error when combining with meta tables
  // PBS-BUG-010: include syncOperations so the pending-protection set below is built
  // from a transactionally consistent outbox view (single scan, no N+1 queries).
  const remoteTables = [...new Set([...syncTables, db.syncMeta, db.syncOperations])];
  await runAsRemote(async () => {
    await db.transaction(
      "rw",
      remoteTables,
      async () => {
        // PBS-BUG-010: protect records with active local sync intent, derived from
        // actual outbox operations — NEVER from entity syncStatus (PBS-BUG-002 stays
        // open: queueSync:false derived rows carry syncStatus:"pending" with no outbox
        // row and must still accept canonical server changes). Mirrors applySnapshot:
        // direct entity:id keys for every unsynced non-terminal op (in_flight included),
        // extended with business-derived affected keys for active sale/purchase/payment/
        // transfer operations.
        const allOps = await db.syncOperations.toArray();
        const pendingSet = new Set<string>(
          allOps
            .filter((o: any) => !o.synced && o.status !== "terminal")
            .map((o) => `${o.entity}:${o.entityId}`),
        );
        const businessEntities = new Set(["sale", "purchase", "payment", "transfer"]);
        for (const op of allOps) {
          if (!businessEntities.has((op as any).entity)) continue;
          if ((op as any).synced) continue;
          if ((op as any).status === "terminal") continue;
          let localEntity: any = null;
          try {
            const entityTable = getTable((op as any).entity);
            if (entityTable) localEntity = await entityTable.get((op as any).entityId);
          } catch {}
          const affected = collectBusinessAffectedKeys(op as any, localEntity);
          for (const k of affected) pendingSet.add(k);
        }
        for (const change of toApply) {
          // Direct table ops without going through applyRemoteChange's runAsRemote (already in remote context)
          const table = getTable(change.entity);
          if (!table) continue;
          // PBS-BUG-010: never overwrite or delete optimistic local state that still
          // has active outbox intent. The local op will later succeed (authoritative
          // state follows) or fail into existing reconciliation. Skipped revisions
          // still advance the cursor below: the revision was seen and deliberately
          // fenced, not failed (PBS-BUG-011 untouched).
          const changeKey = `${change.entity}:${change.entityId}`;
          if (pendingSet.has(changeKey)) {
            if (change.entity === "settings" && change.operation !== "delete" && change.payload && typeof change.payload === "object") {
              await mergeRemoteIntoPendingSettings(table, change.payload, change.revision);
            }
            continue;
          }
          if (change.operation === "delete") {
            await table.delete(change.entityId);
          } else {
            const payload: any = change.payload;
            if (!payload || typeof payload !== "object") continue;
            const toStore = {
              ...payload,
              id: change.entityId,
              syncStatus: "synced",
              lastSyncedAt: Date.now(),
              serverRevision: change.revision,
            };
            await preserveSettingsNavigation(change.entity, change.entityId, toStore, (key) => table.get(key));
            await table.put(toStore);
          }
        }
        await setServerRevision(maxRevision);
        await db.syncMeta.put({ key: "lastSuccessfulSyncAt", value: Date.now() });
      },
    );
  });
  emitDbSyncEvent(toApply);
  // Surface remotely-accepted canonical settings (e.g. language changed on
  // another tab/device). See notifyCanonicalSettingsIfApplied.
  await notifyCanonicalSettingsIfApplied(toApply.map((c) => ({ entity: c.entity, operation: c.operation })));
  // Desktop toast for new remote notifications (not bootstrap)
  try {
    const { notificationService } = await import("../notification.service");
    const { settingsService } = await import("../settings.service");
    const settings: any = await settingsService.get().catch(() => null);
    if (settings?.notifications?.desktopEnabled && typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
      for (const ch of toApply) {
        if (ch.entity === "notification" && ch.operation === "create" && ch.payload) {
          const n: any = ch.payload;
          if (n.readAt) continue;
          // Only toast for important types
          const important = ["customer_order", "task", "inventory", "sync", "system"];
          if (!important.includes(n.type)) continue;
          try {
            // Keyed rows resolve in the viewer's language; legacy rows fall
            // back to the stored text (same output as before for old rows).
            const { formatNotificationAmount, resolveNotificationTitle, resolveNotificationMessage } = await import("../../lib/notification-presentation");
            const { getCachedSettings, DEFAULT_SETTINGS } = await import("../../lib/settings");
            const lang = getCachedSettings()?.language ?? DEFAULT_SETTINGS.language;
            new Notification(resolveNotificationTitle(n as any, lang), {
              body: resolveNotificationMessage(n as any, lang, (amount, currency) => formatNotificationAmount(amount, currency, lang)),
            });
          } catch {
            try {
              new Notification(n.title, { body: n.message });
            } catch {}
          }
        }
      }
    }
  } catch {}
}

function collectBusinessAffectedKeys(op: any, localEntity: any | null): Set<string> {
  const keys = new Set<string>();
  const entity = op.entity as string;
  const payload: any = op.payload || {};
  try {
    if (entity === "sale") {
      // For sale, protect sale id itself already in pendingSet, but also customer and products
      const customerIds = new Set<string>();
      const productIds = new Set<string>();
      // Payload new
      if (payload.customerId) customerIds.add(String(payload.customerId));
      if (Array.isArray(payload.items)) for (const it of payload.items) if (it?.productId) productIds.add(String(it.productId));
      // Local existing (old) for update/delete
      if (localEntity) {
        if (localEntity.customerId) customerIds.add(String(localEntity.customerId));
        if (Array.isArray(localEntity.items)) for (const it of localEntity.items) if (it?.productId) productIds.add(String(it.productId));
      }
      for (const cid of customerIds) keys.add(`customer:${cid}`);
      for (const pid of productIds) keys.add(`product:${pid}`);
      keys.add(`sale:${op.entityId}`);
    } else if (entity === "purchase") {
      const supplierIds = new Set<string>();
      const productIds = new Set<string>();
      if (payload.supplierId) supplierIds.add(String(payload.supplierId));
      if (Array.isArray(payload.items)) for (const it of payload.items) if (it?.productId) productIds.add(String(it.productId));
      if (localEntity) {
        if (localEntity.supplierId) supplierIds.add(String(localEntity.supplierId));
        if (Array.isArray(localEntity.items)) for (const it of localEntity.items) if (it?.productId) productIds.add(String(it.productId));
      }
      for (const sid of supplierIds) keys.add(`supplier:${sid}`);
      for (const pid of productIds) keys.add(`product:${pid}`);
      keys.add(`purchase:${op.entityId}`);
    } else if (entity === "payment") {
      const accountIds = new Set<string>();
      const entityKeys = new Set<string>();
      const payloadAccount = payload.accountId ? String(payload.accountId) : null;
      const payloadEntityType = payload.entityType ? String(payload.entityType) : null;
      const payloadEntityId = payload.entityId ? String(payload.entityId) : null;
      if (payloadAccount) accountIds.add(payloadAccount);
      if (payloadEntityType && payloadEntityId && ["supplier","customer","worker"].includes(payloadEntityType)) entityKeys.add(`${payloadEntityType}:${payloadEntityId}`);
      if (payloadEntityType === "expense" && payloadEntityId) {
        // expense entity itself not pending-protected? but bank still
      }
      // Old from localEntity (for update/delete payload may not contain old)
      if (localEntity) {
        if (localEntity.accountId) accountIds.add(String(localEntity.accountId));
        if (localEntity.entityType && localEntity.entityId && ["supplier","customer","worker"].includes(String(localEntity.entityType))) entityKeys.add(`${String(localEntity.entityType)}:${String(localEntity.entityId)}`);
      }
      // Also consider op.entityId is payment id itself
      keys.add(`payment:${op.entityId}`);
      for (const aid of accountIds) keys.add(`bankAccount:${aid}`);
      for (const ek of entityKeys) keys.add(ek);
    } else if (entity === "transfer") {
      const accIds = new Set<string>();
      if (payload.fromAccountId) accIds.add(String(payload.fromAccountId));
      if (payload.toAccountId) accIds.add(String(payload.toAccountId));
      if (localEntity) {
        if (localEntity.fromAccountId) accIds.add(String(localEntity.fromAccountId));
        if (localEntity.toAccountId) accIds.add(String(localEntity.toAccountId));
      }
      keys.add(`transfer:${op.entityId}`);
      for (const aid of accIds) keys.add(`bankAccount:${aid}`);
    }
  } catch {}
  return keys;
}

export async function applySnapshot(snapshot: Record<string, any[]>, currentRevision: number): Promise<void> {
  const entries = Object.entries(snapshot);
  // Empty snapshot is still canonical — must reconcile stale locals (remove non-pending records)
  // Do NOT early-return without reconciliation.
  const allChanges: SyncChange[] = [];
  for (const [entity, docs] of entries) {
    for (const doc of docs as any[]) {
      allChanges.push({
        revision: currentRevision,
        entity,
        entityId: doc.id,
        operation: "create",
        payload: doc,
      } as any);
    }
  }
  const syncTablesSnapshot = getAllSyncTables();
  const snapshotTables = [...new Set([...syncTablesSnapshot, db.syncMeta, db.syncOperations])];
  await runAsRemote(async () => {
    await db.transaction(
      "rw",
      snapshotTables,
      async () => {
        // Build pending set from syncOperations where status !== terminal and not synced (skip overwriting local pending).
        // Exception: if pending operation just rejected and was deleted, its canonical should overwrite — so terminal ops not in set.
        const allOps = await db.syncOperations.toArray();
        const pendingSet = new Set<string>(
          allOps
            .filter((o: any) => !o.synced && o.status !== "terminal")
            .map((o) => `${o.entity}:${o.entityId}`)
        );
        // Extend pendingSet with derived business keys: queueSync:false for derived entities
        // Business authoritative ops protect their affected derived records from snapshot overwrite
        const businessEntities = new Set(["sale","purchase","payment","transfer"]);
        for (const op of allOps) {
          if (!businessEntities.has(op.entity)) continue;
          if ((op as any).synced) continue;
          if ((op as any).status === "terminal") continue;
          if ((op as any).status === "in_flight") {
            // in_flight also protects derived keys (still pending optimistic)
            // Need to also protect? But in_flight will be resolved before snapshot? Keep for safety.
          }
          if (!op.entity || !op.entityId) continue;
          // Determine if this op is still pending (includes in_flight for protection)
          const isPendingLike = !(op as any).synced && (op as any).status !== "terminal";
          if (!isPendingLike) continue;
          let localEntity: any = null;
          try {
            const table = getTable(op.entity);
            if (table) localEntity = await table.get(op.entityId);
          } catch {}
          const affected = collectBusinessAffectedKeys(op, localEntity);
          for (const k of affected) pendingSet.add(k);
        }
        // Upsert server records, but preserve pending locals (do not overwrite).
        for (const [entity, docs] of entries) {
          const table = getTable(entity);
          if (!table) continue;
          for (const doc of docs as any[]) {
            const key = `${entity}:${doc.id}`;
            if (pendingSet.has(key)) {
              // Do not overwrite local pending — keeps optimistic state until pushed.
              if (entity === "settings") await mergeRemoteIntoPendingSettings(table, doc);
              continue;
            }
            // Settings revision guard: a synced local settings document with a
            // newer (or equal) revision must not be overwritten by an older or
            // same-revision remote snapshot. Missing/invalid incoming revisions
            // are never treated as newer than a valid local revision.
            const incomingRev = entity === "settings" && isValidEntityRevision((doc as any)?.serverRevision)
              ? (doc as any).serverRevision
              : 0;
            if (entity === "settings") {
              const localRow: any = await table.get((doc as any).id);
              const localRev = isValidEntityRevision(localRow?.serverRevision) ? localRow.serverRevision : 0;
              // An unversioned incoming settings row cannot establish that it
              // is newer than any existing local preference. Preserve the local
              // row rather than infer ordering from the global snapshot cursor.
              if (localRow && (!incomingRev || (localRev > 0 && incomingRev <= localRev))) {
                continue;
              }
            }
            const toStore = {
              ...doc,
              syncStatus: "synced",
              lastSyncedAt: Date.now(),
              // Snapshot documents carry entity revisions; the global cursor is
              // only the pull watermark and must never be copied into a row.
              serverRevision: isValidEntityRevision((doc as any)?.serverRevision)
                ? (doc as any).serverRevision
                : 0,
            };
            await preserveSettingsNavigation(entity, doc.id, toStore, (id) => table.get(id));
            await table.put(toStore);
          }
        }
        // Reconciliation: remove stale local records not in snapshot and without pending
        for (const [entity, docs] of entries) {
          const table = getTable(entity);
          if (!table) continue;
          const serverIds = new Set((docs as any[]).map((d: any) => d.id));
          const localAll: any[] = await table.toArray();
          for (const local of localAll) {
            if (!serverIds.has(local.id)) {
              const key = `${entity}:${local.id}`;
              if (!pendingSet.has(key)) {
                if (entity === "settings" && preserveNewerSettingsWhenSnapshotOmitsRow(local, currentRevision)) {
                  continue;
                }
                await table.delete(local.id);
              }
            }
          }
        }
        // Also handle entities not in snapshot at all (e.g., if snapshot empty for some entity, all locals are stale)
        // For entities not present in snapshot keys, we consider snapshot empty -> all locals are stale unless pending
        const snapshotEntities = new Set(entries.map(([e]) => e));
        const allEntityNames = [...SYNC_ENTITIES];
        for (const ent of allEntityNames) {
          if (!snapshotEntities.has(ent)) {
            const table = getTable(ent);
            if (!table) continue;
            const localAll: any[] = await table.toArray();
            for (const local of localAll) {
              const key = `${ent}:${local.id}`;
              if (!pendingSet.has(key)) {
                if (ent === "settings" && preserveNewerSettingsWhenSnapshotOmitsRow(local, currentRevision)) {
                  continue;
                }
                await table.delete(local.id);
              }
            }
          }
        }
        await setServerRevision(currentRevision);
        await db.syncMeta.put({ key: "lastSuccessfulSyncAt", value: Date.now() });
      },
    );
  });
  emitDbSyncEvent(allChanges);
  await notifyCanonicalSettingsIfApplied([
    ...allChanges.map((c: any) => ({ entity: c.entity, operation: c.operation })),
    { entity: "settings", operation: "update" },
  ]);
}

/**
 * Entity-scoped snapshot apply for chunked migration. Same pending-fence
 * semantics as applySnapshot but strictly per-entity: upserts non-pending
 * docs, then deletes locals of THIS entity missing from serverDocs.
 * Does NOT touch the revision cursor (finalizeSnapshotMigration does) and
 * does NOT reconcile other entities. Memory bounded by one entity.
 */
export async function applySnapshotEntity(entity: string, serverDocs: any[], snapshotWatermark?: number): Promise<void> {
  const table = getTable(entity);
  if (!table) return;
  const snapshotTables = [...new Set([...getAllSyncTables(), db.syncMeta, db.syncOperations])];
  await runAsRemote(async () => {
    await db.transaction("rw", snapshotTables, async () => {
      const allOps = await db.syncOperations.toArray();
      const pendingSet = new Set<string>(
        allOps.filter((o: any) => !o.synced && o.status !== "terminal").map((o) => `${o.entity}:${o.entityId}`),
      );
      const businessEntities = new Set(["sale", "purchase", "payment", "transfer"]);
      for (const op of allOps) {
        if (!businessEntities.has(op.entity)) continue;
        if ((op as any).synced || (op as any).status === "terminal") continue;
        if (!op.entity || !op.entityId) continue;
        let localEntity: any = null;
        try {
          const t = getTable(op.entity);
          if (t) localEntity = await t.get(op.entityId);
        } catch {}
        for (const k of collectBusinessAffectedKeys(op, localEntity)) pendingSet.add(k);
      }
      for (const doc of serverDocs) {
        const key = `${entity}:${doc.id}`;
        if (pendingSet.has(key)) {
          if (entity === "settings") await mergeRemoteIntoPendingSettings(table, doc);
          continue;
        }
        if (entity === "settings") {
          const incomingRev = isValidEntityRevision((doc as any)?.serverRevision)
            ? (doc as any).serverRevision
            : 0;
          const localRow: any = await table.get((doc as any).id);
          const localRev = isValidEntityRevision(localRow?.serverRevision) ? localRow.serverRevision : 0;
          if (localRow && (!incomingRev || (localRev > 0 && incomingRev <= localRev))) continue;
        }
        const toStore = {
          ...doc,
          syncStatus: "synced",
          lastSyncedAt: Date.now(),
          // Snapshot documents carry their own entity revision. The migration
          // cursor is global and must not be copied into an entity row.
          serverRevision: isValidEntityRevision((doc as any)?.serverRevision) ? (doc as any).serverRevision : 0,
        };
        await preserveSettingsNavigation(entity, doc.id, toStore, (id) => table.get(id));
        await table.put(toStore);
      }
      const serverIds = new Set(serverDocs.map((d: any) => d.id));
      const localAll: any[] = await table.toArray();
      for (const local of localAll) {
        if (!serverIds.has(local.id) && !pendingSet.has(`${entity}:${local.id}`)) {
          if (entity === "settings" && preserveNewerSettingsWhenSnapshotOmitsRow(local, snapshotWatermark)) {
            continue;
          }
          await table.delete(local.id);
        }
      }
    });
  });
  emitDbSyncEvent(
    serverDocs.map((d: any) => ({ revision: 0, entity, entityId: d.id, operation: "create", payload: d }) as SyncChange),
  );
}

export async function finalizeSnapshotMigration(currentRevision: number): Promise<void> {
  await setServerRevision(currentRevision);
  await db.syncMeta.put({ key: "lastSuccessfulSyncAt", value: Date.now() });
  await notifyCanonicalSettingsIfApplied([{ entity: "settings", operation: "update" }]);
}

export async function applyBootstrapChanges(changes: SyncChange[], currentRevision: number): Promise<void> {
  if (changes.length === 0) {
    await setServerRevision(currentRevision);
    return;
  }
  await applyRemoteChanges(changes);
}
