import { db } from "../lib/database/db";
import type { Settings } from "../types/settings/settings";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { generateId } from "../lib/id";
import { coalescePendingOperations } from "../services/sync/queue";

const SETTINGS_ID = "settings";

const SETTINGS_METADATA_KEYS = new Set(["id", "syncStatus", "serverRevision", "lastSyncedAt", "createdAt", "updatedAt"]);

function settingsPayload(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return { ...DEFAULT_SETTINGS };
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (!SETTINGS_METADATA_KEYS.has(key) && key !== "rvbNavigationStyle") result[key] = field;
  }
  return result;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

function mergeSettingsIntent(
  server: Record<string, unknown>,
  intent: Record<string, unknown>,
  base: Record<string, unknown>,
): Record<string, unknown> {
  const merged = { ...server };
  for (const [key, value] of Object.entries(intent)) {
    if (SETTINGS_METADATA_KEYS.has(key) || key === "rvbNavigationStyle") continue;
    if (!valuesEqual(value, base[key])) merged[key] = value;
  }
  return merged;
}

type StoredSettings = Settings & {
  id: string;
} & { syncStatus?: string; serverRevision?: number; lastSyncedAt?: number };

async function queueSettingsUpsert(
  operationId: string,
  payload: StoredSettings,
  baseRevision: number,
  clientId: string,
  createdAt: number,
  basePayload: Record<string, unknown>,
): Promise<number[]> {
  const allOps = await db.syncOperations.toArray();
  const sameKeyOps = allOps.filter(
    (o: any) => o.entity === "settings" && o.entityId === SETTINGS_ID && !o.synced,
  );
  const mutablePending = sameKeyOps
    .filter((o: any) => {
      const s = (o as any).status;
      return s === "pending" || s === undefined || s === null;
    })
    .sort((a: any, b: any) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const claimed = sameKeyOps
    .filter((o: any) => (o as any).status === "in_flight" || (o as any).status === "retrying")
    .sort((a: any, b: any) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

  if (mutablePending.length > 0) {
    const first: any = mutablePending[0];
    let mergedPayload: any = { ...(first.payload as any) };
    for (let i = 1; i < mutablePending.length; i++) {
      mergedPayload = { ...mergedPayload, ...(mutablePending[i].payload as any) };
    }
    mergedPayload = { ...mergedPayload, ...payload };
    if (payload.id) mergedPayload.id = payload.id;
    const retainedBase =
      typeof first.baseRevision === "number" && first.baseRevision > 0
        ? first.baseRevision
        : baseRevision;
    await db.syncOperations.update(first.id!, {
      payload: mergedPayload,
      basePayload: (first as any).basePayload ?? basePayload,
      createdAt,
      baseRevision: retainedBase,
    } as any);
    const extraIds = mutablePending.slice(1).map((o: any) => o.id!);
    if (extraIds.length > 0) await db.syncOperations.bulkDelete(extraIds);
    return typeof first.id === "number" ? [first.id] : [];
  } else if (claimed.length > 0) {
    const parent: any = claimed[0];
    const rowId = await db.syncOperations.add({
      operationId,
      entity: "settings",
      entityId: SETTINGS_ID,
      operation: "upsert",
      payload,
      basePayload: (parent as any).basePayload ?? basePayload,
      createdAt,
      synced: false,
      attempts: 0,
      baseRevision,
      clientId,
      status: "pending",
      dependsOnOperationId: parent.operationId,
      parentOperationId: parent.operationId,
    } as any);
    return typeof rowId === "number" ? [rowId] : [];
  } else {
    const rowId = await db.syncOperations.add({
      operationId,
      entity: "settings",
      entityId: SETTINGS_ID,
      operation: "upsert",
      payload,
      basePayload,
      createdAt,
      synced: false,
      attempts: 0,
      baseRevision,
      clientId,
      status: "pending",
    } as any);
    return typeof rowId === "number" ? [rowId] : [];
  }
}

export class SettingsRepository {
  async get(): Promise<Settings | undefined> {
    const settings = await db.settings.get(SETTINGS_ID);
    return settings;
  }

  /** Apply the one-time navigation migration without writing a stale full-row snapshot. */
  async repairNavigationStyle(style: Settings["navigationStyle"]): Promise<Settings | undefined> {
    const operationId = generateId();
    let changed = false;
    await db.transaction("rw", db.settings, db.syncOperations, db.syncMeta, async () => {
      const existing: any = await db.settings.get(SETTINGS_ID);
      if (!existing) return;
      const next = { ...existing } as StoredSettings & { rvbNavigationStyle?: unknown };
      delete next.rvbNavigationStyle;
      next.navigationStyle = style;
      next.syncStatus = "pending";

      let baseRevision = 0;
      if (typeof existing.serverRevision === "number" && existing.serverRevision > 0) {
        baseRevision = existing.serverRevision;
      } else {
        const meta = await db.syncMeta.get("serverRevision");
        if (typeof meta?.value === "number") baseRevision = meta.value;
      }
      let clientId = "unknown";
      const clientMeta = await db.syncMeta.get("clientId");
      if (typeof clientMeta?.value === "string" && clientMeta.value) {
        clientId = clientMeta.value;
      } else {
        clientId = generateId();
        await db.syncMeta.put({ key: "clientId", value: clientId });
      }
      const createdAt = Date.now();
      await db.settings.put(next);
      await queueSettingsUpsert(operationId, next, baseRevision, clientId, createdAt, settingsPayload(existing));
      changed = true;
    });
    if (changed) import("../services/sync/manager").then((m) => m.triggerSync()).catch(() => {});
    return this.get();
  }

  /**
   * Rebase a rejected settings intent on an authoritative settings-document
   * revision. A newer pending save wins; an unclaimed pending operation is
   * safely rebased in place; otherwise a fresh operationId is created because
   * the server has already recorded the rejected operationId as terminal.
   */
  async rebaseAfterStaleConflict(
    intent: Partial<Settings>,
    authoritativeRevision: number,
    serverSettings: Partial<Settings>,
    basePayload?: Record<string, unknown>,
  ): Promise<{ settings: Settings; operationRowIds: number[] } | undefined> {
    if (!Number.isSafeInteger(authoritativeRevision) || authoritativeRevision <= 0) {
      throw new Error("SETTINGS_REBASE_INVALID_DOCUMENT_REVISION");
    }
    const operationId = generateId();
    let result: Settings | undefined;
    let operationRowIds: number[] = [];

    await db.transaction("rw", db.settings, db.syncOperations, db.syncMeta, async () => {
      const current: any = await db.settings.get(SETTINGS_ID);
      if (!current) throw new Error("SETTINGS_REBASE_LOCAL_ROW_MISSING");
      if (Number.isSafeInteger(current.serverRevision) && current.serverRevision > authoritativeRevision) {
        throw new Error(`SETTINGS_REBASE_SNAPSHOT_OLDER_THAN_LOCAL_ROW:${current.serverRevision}>${authoritativeRevision}`);
      }

      const allOps = await db.syncOperations.toArray();
      const active = allOps.filter(
        (op: any) => op.entity === "settings" && op.entityId === SETTINGS_ID && !op.synced && op.status !== "terminal",
      );
      if (active.some((op: any) => op.status === "in_flight" || op.status === "retrying")) {
        throw new Error("SETTINGS_REBASE_OPERATION_ALREADY_CLAIMED");
      }

      const remoteBase = settingsPayload(serverSettings);
      const activeOrdered = [...active].sort((a: any, b: any) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
      const localIntent = activeOrdered.length > 0
        ? settingsPayload(activeOrdered[activeOrdered.length - 1].payload)
        : settingsPayload(intent);
      const intentBase = activeOrdered.length > 0
        ? settingsPayload(activeOrdered[0].basePayload ?? basePayload ?? DEFAULT_SETTINGS)
        : settingsPayload(basePayload ?? DEFAULT_SETTINGS);
      const mergedSettings = mergeSettingsIntent(remoteBase, localIntent, intentBase);

      const next: StoredSettings = {
        ...remoteBase,
        ...mergedSettings,
        id: SETTINGS_ID,
        syncStatus: "pending",
        serverRevision: authoritativeRevision,
      } as StoredSettings;
      await db.settings.put(next);

      const hasLocalChanges = Object.entries(mergedSettings).some(([key, value]) => !valuesEqual(value, remoteBase[key]));
      if (active.length === 0 && !hasLocalChanges) {
        next.syncStatus = "synced";
        await db.settings.put(next);
        result = next;
        return;
      }

      const clientMeta = await db.syncMeta.get("clientId");
      let clientId = typeof clientMeta?.value === "string" && clientMeta.value ? clientMeta.value : "unknown";
      if (clientId === "unknown") {
        clientId = generateId();
        await db.syncMeta.put({ key: "clientId", value: clientId });
      }
      operationRowIds = await queueSettingsUpsert(
        operationId,
        next,
        authoritativeRevision,
        clientId,
        Date.now(),
        remoteBase,
      );
      for (const rowId of operationRowIds) {
        await db.syncOperations.update(rowId, {
          baseRevision: authoritativeRevision,
          basePayload: remoteBase,
        } as any);
      }
      result = next;
    });

    return result ? { settings: result, operationRowIds } : undefined;
  }

  async save(settings: Settings, opts: { source?: "local" | "remote"; serverRevision?: number } = {}): Promise<void> {
    const source = opts.source ?? "local";
    const storedSettings: StoredSettings = {
      id: SETTINGS_ID,
      ...settings,
    };
    if (source === "local") {
      (storedSettings as any).syncStatus = "pending";
      const { generateId: genId } = await import("../lib/id");
      const opId = genId();
      // Revision authority for a settings operation is the settings row's own
      // last known serverRevision (the revision the backend compares against for
      // this entity). Fall back to the global sync cursor only when the row has
      // no recorded revision; never manufacture a value.
      let baseRevision = 0;
      let clientId = "unknown";
      let existingRow: any = undefined;
      try {
        existingRow = await db.settings.get(SETTINGS_ID);
        if (typeof existingRow?.serverRevision === "number" && existingRow.serverRevision > 0) {
          baseRevision = existingRow.serverRevision;
        } else {
          const meta = await db.syncMeta.get("serverRevision");
          if (typeof meta?.value === "number") baseRevision = meta.value as number;
        }
      } catch {}
      const basePayload = settingsPayload(existingRow ?? DEFAULT_SETTINGS);
      try {
        const c = await db.syncMeta.get("clientId");
        if (c?.value && typeof c.value === "string") clientId = c.value as string;
        else {
          clientId = genId();
          await db.syncMeta.put({ key: "clientId", value: clientId });
        }
      } catch {}

      // Preserve the row's last known serverRevision across the optimistic local
      // write so subsequent saves keep an authoritative baseRevision.
      if (typeof existingRow?.serverRevision === "number") {
        (storedSettings as any).serverRevision = existingRow.serverRevision;
      }
      await db.transaction("rw", db.settings, db.syncOperations, db.syncMeta, async () => {
        await db.settings.put(storedSettings);
        await queueSettingsUpsert(opId, storedSettings, baseRevision, clientId, Date.now(), basePayload);
      });
      import("../services/sync/manager").then((m) => m.triggerSync()).catch(() => {});
    } else {
      const { runAsRemote } = await import("../lib/database/sync-hooks");
      await runAsRemote(async () => {
        (storedSettings as any).syncStatus = "synced";
        (storedSettings as any).lastSyncedAt = Date.now();
        if (opts.serverRevision !== undefined) (storedSettings as any).serverRevision = opts.serverRevision;
        await db.settings.put(storedSettings);
      });
    }
  }

  async applyRemote(settings: Settings, serverRevision: number): Promise<void> {
    return this.save(settings, { source: "remote", serverRevision });
  }

  async delete(opts: { source?: "local" | "remote" } = {}): Promise<void> {
    const source = opts.source ?? "local";
    if (source === "local") {
      const existing: any = await db.settings.get(SETTINGS_ID).catch(() => undefined);
      const baseRevision =
        typeof existing?.serverRevision === "number" && existing.serverRevision > 0
          ? existing.serverRevision
          : await (async () => {
              const meta = await db.syncMeta.get("serverRevision").catch(() => undefined);
              return typeof meta?.value === "number" ? (meta.value as number) : 0;
            })();
      const { generateId: genId } = await import("../lib/id");
      const opId = genId();
      let clientId = "unknown";
      try {
        const c = await db.syncMeta.get("clientId");
        if (c?.value && typeof c.value === "string") clientId = c.value as string;
        else {
          clientId = genId();
          await db.syncMeta.put({ key: "clientId", value: clientId });
        }
      } catch {}
      await db.transaction("rw", db.settings, db.syncOperations, db.syncMeta, async () => {
        await db.settings.delete(SETTINGS_ID);
        await coalescePendingOperations("settings" as any, SETTINGS_ID, "delete", { id: SETTINGS_ID } as any, {
          operationId: opId,
          baseRevision,
          clientId,
          createdAt: Date.now(),
        });
      });
      import("../services/sync/manager").then((m) => m.triggerSync()).catch(() => {});
    } else {
      const { runAsRemote } = await import("../lib/database/sync-hooks");
      await runAsRemote(async () => {
        await db.settings.delete(SETTINGS_ID);
      });
    }
  }
}

export const settingsRepository = new SettingsRepository();
