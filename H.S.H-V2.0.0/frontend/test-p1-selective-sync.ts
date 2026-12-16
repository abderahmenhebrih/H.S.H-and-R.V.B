import "fake-indexeddb/auto";
import { db } from "./src/lib/database/db";
import { syncPendingOperations } from "./src/services/sync/client";

const SETTINGS_ID = "settings";

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("PASS:", msg);
  }
}

async function reset() {
  await db.delete();
  await db.open();
}

async function main() {
  const originalFetch = globalThis.fetch;

  // Scenario 1: settings-only stale conflict
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({
    id: SETTINGS_ID,
    language: "fr",
    currency: "DA",
    customerTypes: [],
    workerPositions: [],
    vehicleTypes: [],
    expenseTypes: [],
    syncStatus: "pending",
    serverRevision: 5,
  } as any);
  await db.syncOperations.add({
    operationId: "settings-op-1",
    entity: "settings",
    entityId: SETTINGS_ID,
    operation: "upsert",
    payload: { id: SETTINGS_ID, language: "fr" },
    createdAt: Date.now(),
    synced: false,
    attempts: 0,
    baseRevision: 4,
    clientId: "test-client",
    status: "pending",
  } as any);

  const calls1 = { bootstrap: 0, snapshot: 0, post: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      calls1.post++;
      return new Response(
        JSON.stringify({
          success: false,
          results: [
            {
              operationId: "settings-op-1",
              entity: "settings",
              entityId: SETTINGS_ID,
              operation: "upsert",
              success: false,
              message: "CONFLICT_STALE_REVISION",
              error: "CONFLICT_STALE_REVISION",
              retryable: false,
              conflict: true,
            },
          ],
          currentRevision: 150,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.includes("/api/sync/snapshot")) {
      calls1.snapshot++;
      return new Response(
        JSON.stringify({
          entity: "settings",
          docs: [
            {
              id: SETTINGS_ID,
              language: "en",
              currency: "DA",
              customerTypes: [],
              workerPositions: [],
              vehicleTypes: [],
              expenseTypes: [],
              syncStatus: "synced",
              serverRevision: 125,
            },
          ],
          nextCursor: null,
          hasMore: false,
          currentRevision: 150,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls1.bootstrap++;
      return new Response(JSON.stringify({ snapshot: {}, currentRevision: 6 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 6 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as any;

  const beforeCursor = await db.syncMeta.get("serverRevision");
  const res1 = await syncPendingOperations();
  const afterCursor = await db.syncMeta.get("serverRevision");

  assert(calls1.bootstrap === 0, "settings-only: full bootstrap not called");
  assert(calls1.snapshot === 1, "settings-only: settings snapshot called");
  assert(calls1.post === 1, "settings-only: replay waits for normal pull");
  assert(res1.settingsConflictSuccessorRowIds?.length === 1, "settings-only: replay operation captured for post-pull rebase");
  assert((beforeCursor as any)?.value === 5, "settings-only: cursor before unchanged");
  assert((afterCursor as any)?.value === 5, "settings-only: global cursor not advanced");
  const row1 = await db.settings.get(SETTINGS_ID);
  assert((row1 as any)?.language === "fr", "settings-only: latest local language intent preserved");
  assert((row1 as any)?.serverRevision === 125, "settings-only: document revision retained while replay is pending");
  const replay1 = (await db.syncOperations.toArray()).find((o: any) => o.entity === "settings" && o.status === "pending");
  assert(!!replay1 && replay1.operationId !== "settings-op-1" && replay1.baseRevision === 125, "settings-only: fresh replay op uses document revision");

  // Scenario 2: mixed terminal conflict triggers full bootstrap
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.customers.put({ id: "cust-1", name: "X", phone: "0", type: "regular", balance: 0, syncStatus: "synced", serverRevision: 5 } as any);
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({
    operationId: "settings-op-2",
    entity: "settings",
    entityId: SETTINGS_ID,
    operation: "upsert",
    payload: { id: SETTINGS_ID, language: "fr" },
    createdAt: Date.now(),
    synced: false,
    attempts: 0,
    baseRevision: 4,
    clientId: "test-client",
    status: "pending",
  } as any);
  await db.syncOperations.add({
    operationId: "customer-op-1",
    entity: "customer",
    entityId: "cust-1",
    operation: "update",
    payload: { id: "cust-1", name: "Y" },
    createdAt: Date.now() + 1,
    synced: false,
    attempts: 0,
    baseRevision: 4,
    clientId: "test-client",
    status: "pending",
  } as any);

  const calls2 = { bootstrap: 0, snapshot: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      const request = JSON.parse(String(init?.body || "{}"));
      const operations = request.operations || [];
      if (operations.every((op: any) => op.operationId !== "settings-op-2" && op.operationId !== "customer-op-1")) {
        return new Response(JSON.stringify({
          success: true,
          results: operations.map((op: any) => ({
            operationId: op.operationId,
            entity: op.entity,
            entityId: op.entityId,
            operation: op.operation,
            success: true,
            message: "Entity synchronized.",
            revision: 7,
            canonicalEntity: { ...op.payload, serverRevision: 7 },
          })),
          currentRevision: 7,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(
        JSON.stringify({
          success: false,
          results: [
            {
              operationId: "settings-op-2",
              entity: "settings",
              entityId: SETTINGS_ID,
              operation: "upsert",
              success: false,
              message: "CONFLICT_STALE_REVISION",
              error: "CONFLICT_STALE_REVISION",
              retryable: false,
              conflict: true,
            },
            {
              operationId: "customer-op-1",
              entity: "customer",
              entityId: "cust-1",
              operation: "update",
              success: false,
              message: "CONFLICT_STALE_REVISION",
              error: "CONFLICT_STALE_REVISION",
              retryable: false,
              conflict: true,
            },
          ],
          currentRevision: 150,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls2.bootstrap++;
      return new Response(
        JSON.stringify({
          snapshot: {
            settings: [
              {
                id: SETTINGS_ID,
                language: "en",
                currency: "DA",
                customerTypes: [],
                workerPositions: [],
                vehicleTypes: [],
                expenseTypes: [],
                syncStatus: "synced",
                serverRevision: 6,
              },
            ],
            customer: [{ id: "cust-1", name: "Server", phone: "0", type: "regular", balance: 0, syncStatus: "synced", serverRevision: 6 }],
          },
          currentRevision: 6,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.includes("/api/sync/snapshot")) {
      calls2.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [], nextCursor: null, hasMore: false, currentRevision: 6 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 6 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as any;

  await syncPendingOperations();
  assert(calls2.bootstrap === 1, "mixed: full bootstrap called");
  assert(calls2.snapshot === 0, "mixed: selective snapshot not called");
  assert((await db.settings.get(SETTINGS_ID) as any)?.language === "fr", "mixed: local settings intent survives full bootstrap");
  assert((await db.syncOperations.toArray()).some((o: any) => o.entity === "settings" && o.status === "pending"), "mixed: fresh settings replay remains queued");


  // Scenario 3: empty settings snapshot triggers full-bootstrap fallback
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "settings-op-3", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  const calls3 = { bootstrap: 0, snapshot: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-3", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls3.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls3.bootstrap++;
      return new Response(JSON.stringify({ snapshot: { settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 150 }] }, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  await syncPendingOperations();
  assert(calls3.bootstrap === 1, "empty snapshot: full bootstrap fallback called");
  assert(calls3.snapshot === 1, "empty snapshot: selective snapshot attempted");
  assert((await db.settings.get(SETTINGS_ID) as any)?.language === "fr", "empty selective snapshot: local language intent survives fallback");

  // Scenario 4: missing settings document triggers fallback
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "settings-op-4", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  const calls4 = { bootstrap: 0, snapshot: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-4", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls4.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [{ id: "other", serverRevision: 0 }], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls4.bootstrap++;
      return new Response(JSON.stringify({ snapshot: { settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 150 }] }, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  await syncPendingOperations();
  assert(calls4.bootstrap === 1, "missing document: full bootstrap fallback called");

  // Scenario 5: missing/zero serverRevision triggers fallback
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "settings-op-5", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  const calls5 = { bootstrap: 0, snapshot: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-5", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls5.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 }], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls5.bootstrap++;
      return new Response(JSON.stringify({ snapshot: { settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 150 }] }, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  await syncPendingOperations();
  assert(calls5.bootstrap === 1, "zero revision: full bootstrap fallback called");

  // Scenario 6: final settings-row verification read failure triggers fallback
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "settings-op-6", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  const calls6 = { bootstrap: 0, snapshot: 0 };
  const originalSettingsGet = (db.settings as any).get;
  let settingsGetCount = 0;
  (db.settings as any).get = async function (id: string) {
    settingsGetCount++;
    if (settingsGetCount === 2) throw new Error("final row verification read failed");
    return originalSettingsGet.call(this, id);
  };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-6", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls6.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "synced", serverRevision: 125 }], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls6.bootstrap++;
      return new Response(JSON.stringify({ snapshot: { settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 150 }] }, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  await syncPendingOperations();
  (db.settings as any).get = originalSettingsGet;
  assert(calls6.bootstrap === 1, "row verification failure: full bootstrap fallback called");


  // Scenario 7: pending protected row with incorrect nonzero revision triggers fallback
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 999 } as any);
  await db.syncOperations.add({ operationId: "settings-op-7", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  await db.syncOperations.add({ operationId: "settings-pending-1", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now() + 1, synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending", dependsOnOperationId: "settings-op-7", parentOperationId: "settings-op-7" } as any);
  const calls7 = { bootstrap: 0, snapshot: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-7", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls7.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 125 }], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls7.bootstrap++;
      return new Response(JSON.stringify({ snapshot: { settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 150 }] }, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  const result7 = await syncPendingOperations();
  assert(calls7.bootstrap === 1, "incorrect nonzero revision: full bootstrap fallback attempted");
  assert((await db.settings.get(SETTINGS_ID) as any)?.language === "fr", "incorrect nonzero revision: newer local row preserved");
  assert(result7.reconciliationDeferred === true, "incorrect nonzero revision: reconciliation remains deferred");
  const deferredSettings7 = await db.syncOperations.toArray();
  assert(deferredSettings7.find((o: any) => o.operationId === "settings-op-7")?.status === "retrying", "incorrect nonzero revision: rejected intent remains retryable");
  assert(deferredSettings7.find((o: any) => o.operationId === "settings-pending-1")?.dependsOnOperationId === "settings-op-7", "incorrect nonzero revision: successor remains dependency-gated");

  // Scenario 8: already-correct revision path
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "settings-op-8", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  const calls8 = { bootstrap: 0, snapshot: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-8", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls8.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 125 }], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls8.bootstrap++;
      return new Response(JSON.stringify({ snapshot: { settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 150 }] }, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  await syncPendingOperations();
  const row8 = await db.settings.get(SETTINGS_ID);
  assert((row8 as any)?.serverRevision === 125, "already-correct path: authoritative revision preserved");
  assert(calls8.bootstrap === 0, "already-correct path: no fallback");

  // Scenario 9: failed selective + bootstrap reconciliation retains a retryable parent and its dependency chain.
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "settings-op-9", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending" } as any);
  await db.syncOperations.add({ operationId: "settings-successor-9", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "ar" }, createdAt: Date.now() + 1, synced: false, attempts: 0, baseRevision: 4, clientId: "test-client", status: "pending", dependsOnOperationId: "settings-op-9", parentOperationId: "settings-op-9" } as any);
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      return new Response(JSON.stringify({ success: false, results: [{ operationId: "settings-op-9", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) return new Response("snapshot unavailable", { status: 503 });
    if (u.includes("/api/sync/bootstrap")) return new Response("bootstrap unavailable", { status: 503 });
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  const deferred9 = await syncPendingOperations();
  const deferredOps9 = await db.syncOperations.toArray();
  const parent9 = deferredOps9.find((o: any) => o.operationId === "settings-op-9");
  const successor9 = deferredOps9.find((o: any) => o.operationId === "settings-successor-9");
  assert(deferred9.reconciliationDeferred === true, "reconcile-failure: deferred status returned");
  assert(parent9?.status === "retrying", "reconcile-failure: parent remains retryable");
  assert(successor9?.dependsOnOperationId === "settings-op-9", "reconcile-failure: successor dependency restored");
  assert(deferredOps9.length === 2, "reconcile-failure: no terminal operation silently deleted");

  // Scenario 10: stale conflict preserves changed local language while accepting unrelated server settings.
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({
    operationId: "settings-op-10",
    entity: "settings",
    entityId: SETTINGS_ID,
    operation: "upsert",
    payload: { id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" },
    basePayload: { language: "en", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" },
    createdAt: Date.now(),
    synced: false,
    attempts: 0,
    baseRevision: 4,
    clientId: "test-client",
    status: "pending",
  } as any);
  const calls10 = { bootstrap: 0, snapshot: 0, post: 0 };
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.includes("/api/sync") && String(init?.method || "GET").toUpperCase() === "POST") {
      calls10.post++;
      const request = JSON.parse(String(init?.body || "{}"));
      const operation = request.operations?.[0];
      if (operation?.operationId === "settings-op-10") {
        return new Response(JSON.stringify({ success: false, results: [{ operationId: operation.operationId, entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: false, message: "CONFLICT_STALE_REVISION", error: "CONFLICT_STALE_REVISION", retryable: false, conflict: true }], currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ success: true, results: [{ operationId: operation.operationId, entity: "settings", entityId: SETTINGS_ID, operation: "upsert", success: true, message: "Entity upserted.", revision: 151, canonicalEntity: { ...operation.payload, serverRevision: 151 }, retryable: undefined }], currentRevision: 151 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/snapshot")) {
      calls10.snapshot++;
      return new Response(JSON.stringify({ entity: "settings", docs: [{ id: SETTINGS_ID, language: "en", currency: "$", customerTypes: ["Remote"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "synced", serverRevision: 125 }], nextCursor: null, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/api/sync/bootstrap")) {
      calls10.bootstrap++;
      return new Response(JSON.stringify({ snapshot: {}, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ changes: [], nextRevision: 5, hasMore: false, currentRevision: 150 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  await syncPendingOperations();
  const mergedSettings: any = await db.settings.get(SETTINGS_ID);
  assert(mergedSettings?.language === "ar", "stale-settings-rebase: local language intent preserved");
  assert(mergedSettings?.currency === "$", "stale-settings-rebase: unrelated remote currency retained");
  assert(JSON.stringify(mergedSettings?.customerTypes) === JSON.stringify(["Remote"]), "stale-settings-rebase: unrelated remote settings retained");
  assert(mergedSettings?.serverRevision === 125, "stale-settings-rebase: settings document revision retained");
  assert(calls10.snapshot === 1 && calls10.bootstrap === 0 && calls10.post === 1, "stale-settings-rebase: selective snapshot defers replay until pull");
  const replay10 = (await db.syncOperations.toArray()).find((o: any) => o.entity === "settings" && o.status === "pending");
  assert(!!replay10 && replay10.operationId !== "settings-op-10" && replay10.baseRevision === 125, "stale-settings-rebase: fresh operation queued on document revision");
  assert((await db.syncMeta.get("serverRevision") as any)?.value === 5, "stale-settings-rebase: global cursor unchanged");


  globalThis.fetch = originalFetch;
  console.log("P1 selective sync tests completed.");
}

main().catch((e) => {
  console.error("TEST ERROR:", e);
  process.exitCode = 1;
});
