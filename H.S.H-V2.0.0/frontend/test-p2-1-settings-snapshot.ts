import "fake-indexeddb/auto";
import { db } from "./src/lib/database/db";
import { applyRemoteChanges, applySnapshot, applySnapshotEntity, finalizeSnapshotMigration } from "./src/services/sync/apply";
import { getCachedSettings, publishSettings, RVB_UI_PREFERENCES_EVENT, SETTINGS_EVENT } from "./src/lib/settings";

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
  // 1. Pending local language survives snapshot application
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "pending-op", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 5, clientId: "c", status: "pending" } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 4 }] }, 10);
  const pendingRow = await db.settings.get(SETTINGS_ID);
  assert((pendingRow as any)?.language === "fr", "pending local language survives snapshot");

  // Pending snapshots merge remote-only settings fields with the changed local intent.
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "pending-merge", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" }, basePayload: { language: "en", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 5, clientId: "c", status: "pending" } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "$", customerTypes: ["Remote"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "synced", serverRevision: 12 }] }, 15);
  const mergedPendingRow: any = await db.settings.get(SETTINGS_ID);
  const mergedPendingOp: any = await db.syncOperations.where("operationId").equals("pending-merge").first();
  assert(mergedPendingRow.language === "fr" && mergedPendingRow.currency === "$", "pending merge: local changed language and remote currency preserved");
  assert(JSON.stringify(mergedPendingRow.customerTypes) === JSON.stringify(["Remote"]), "pending merge: remote-only lists preserved");
  assert(mergedPendingRow.serverRevision === 12 && mergedPendingOp.baseRevision === 12, "pending merge: entity and operation revisions rebased");
  assert(JSON.stringify(mergedPendingOp.basePayload) === JSON.stringify({ language: "en", currency: "$", customerTypes: ["Remote"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" }), "pending merge: latest remote base stored");

  // Incremental settings pull merges local intent and still applies later unrelated changes.
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.settings.put({ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "pending-pull", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" }, basePayload: { language: "en", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 5, clientId: "c", status: "pending" } as any);
  await applyRemoteChanges([
    { revision: 12, entity: "settings", entityId: SETTINGS_ID, operation: "update", payload: { id: SETTINGS_ID, language: "en", currency: "$", customerTypes: ["Remote"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" } } as any,
    { revision: 13, entity: "customer", entityId: "remote-customer", operation: "create", payload: { id: "remote-customer", name: "Remote", phone: "0", type: "regular", balance: 0 } } as any,
  ]);
  const pulledSettings: any = await db.settings.get(SETTINGS_ID);
  const pulledCustomer = await db.customers.get("remote-customer");
  assert(pulledSettings.language === "ar" && pulledSettings.currency === "$", `incremental merge: local language and remote settings fields preserved (${pulledSettings.language}/${pulledSettings.currency})`);
  assert(!!pulledCustomer, "incremental merge: unrelated remote update still applied");
  assert((await db.syncMeta.get("serverRevision") as any)?.value === 13, "incremental merge: global cursor advances through applied changes");

  // 2. In-flight settings operation remains protected
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "inflight-op", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "fr" }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 5, clientId: "c", status: "in_flight" } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 4 }] }, 10);
  const inflightRow = await db.settings.get(SETTINGS_ID);
  const inflightOp = await db.syncOperations.where("operationId").equals("inflight-op").first();
  assert((inflightRow as any)?.language === "fr", "in-flight local language survives snapshot");
  assert((inflightOp as any)?.baseRevision === 5 && (inflightOp as any)?.payload.language === "fr", "in-flight operation remains immutable");

  // Retrying operations remain immutable and keep the local row fenced.
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "pending", serverRevision: 5 } as any);
  await db.syncOperations.add({ operationId: "retrying-op", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: { id: SETTINGS_ID, language: "ar" }, basePayload: { language: "en" }, createdAt: Date.now(), synced: false, attempts: 1, baseRevision: 5, clientId: "c", status: "retrying" } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "$", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], serverRevision: 12 }] }, 15);
  const retryingRow = await db.settings.get(SETTINGS_ID);
  const retryingOp = await db.syncOperations.where("operationId").equals("retrying-op").first();
  assert((retryingRow as any)?.language === "ar", "retrying local language remains protected");
  assert((retryingOp as any)?.baseRevision === 5 && (retryingOp as any)?.payload.language === "ar", "retrying operation remains immutable");

  // 3. Synced local French survives older English snapshot
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 10 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 4 }] }, 10);
  const syncedRow = await db.settings.get(SETTINGS_ID);
  assert((syncedRow as any)?.language === "fr", "synced newer local French survives older English snapshot");
  assert((syncedRow as any)?.serverRevision === 10, "synced local revision preserved");

  // 4. Newer remote settings revision is accepted
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 4 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 10 }] }, 10);
  const newerRow = await db.settings.get(SETTINGS_ID);
  assert((newerRow as any)?.language === "en", "newer remote settings revision accepted");
  assert((newerRow as any)?.serverRevision === 10, "newer remote revision stored");

  // 5. Equal revisions preserve local payload
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 10 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 10 }] }, 10);
  const equalRow = await db.settings.get(SETTINGS_ID);
  assert((equalRow as any)?.language === "fr", "equal revision preserves local payload");

  // 6. Missing/zero/invalid incoming revision cannot overwrite valid local
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 10 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 }] }, 10);
  const invalidRow = await db.settings.get(SETTINGS_ID);
  assert((invalidRow as any)?.language === "fr", "invalid incoming revision preserves local");

  // 7. Unrelated remote entities still apply
  await reset();
  await db.customers.put({ id: "cust-1", name: "Old", phone: "0", type: "regular", balance: 0, syncStatus: "synced", serverRevision: 1 } as any);
  await applySnapshot({ customer: [{ id: "cust-1", name: "New", phone: "0", type: "regular", balance: 0, syncStatus: "synced", serverRevision: 10 }] }, 99);
  const customerRow = await db.customers.get("cust-1");
  assert((customerRow as any)?.name === "New", "unrelated remote entity still applies");
  assert((customerRow as any)?.serverRevision === 10, "unrelated entity keeps its document revision");

  // A stale full snapshot whose entity list omits settings cannot delete a newer local row.
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 125 } as any);
  await applySnapshot({ settings: [] }, 100);
  const missingStaleRow = await db.settings.get(SETTINGS_ID);
  assert((missingStaleRow as any)?.language === "fr", "older empty snapshot preserves newer settings row");
  assert((missingStaleRow as any)?.serverRevision === 125, "older empty snapshot preserves row revision");

  // A snapshot watermark at/after the local row revision can authoritatively represent a remote deletion.
  await applySnapshot({ settings: [] }, 150);
  assert(!(await db.settings.get(SETTINGS_ID)), "newer empty snapshot applies remote settings deletion");

  // 8. Selective reconciliation preserves newer local preference
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 10 } as any);
  await applySnapshotEntity("settings", [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 4 }]);
  const selectiveRow = await db.settings.get(SETTINGS_ID);
  assert((selectiveRow as any)?.language === "fr", "selective reconciliation preserves newer local preference");

  // Selective/snapshot-migration applies the document revision, not a global watermark.
  await reset();
  await applySnapshotEntity("settings", [{ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], serverRevision: 125 }]);
  const importedSelectiveRow = await db.settings.get(SETTINGS_ID);
  assert((importedSelectiveRow as any)?.serverRevision === 125, "selective import: document revision retained");
  assert(!(await db.syncMeta.get("serverRevision")), "selective import: global cursor untouched");

  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 125 } as any);
  await applySnapshotEntity("settings", [], 100);
  assert((await db.settings.get(SETTINGS_ID) as any)?.language === "fr", "older selective empty snapshot preserves newer settings row");


  // Issue A: existing local invalid revision + incoming invalid revision
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 }] }, 999);
  const invalidInvalidRow = await db.settings.get(SETTINGS_ID);
  assert((invalidInvalidRow as any)?.language === "fr", "invalid local + invalid incoming: local language preserved");
  assert((invalidInvalidRow as any)?.serverRevision === 0, "invalid local + invalid incoming: local revision preserved");

  // Invalid/missing incoming revision does not override an existing local row.
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced" }] }, 999);
  const missingIncomingRow = await db.settings.get(SETTINGS_ID);
  assert((missingIncomingRow as any)?.language === "ar", "missing incoming revision: local language preserved");
  assert((missingIncomingRow as any)?.serverRevision === 0, "missing incoming revision: global cursor not copied");

  // Issue A: existing local invalid revision + incoming valid revision
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 } as any);
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 7 }] }, 999);
  const invalidValidRow = await db.settings.get(SETTINGS_ID);
  assert((invalidValidRow as any)?.language === "en", "invalid local + valid incoming: incoming applied");
  assert((invalidValidRow as any)?.serverRevision === 7, "invalid local + valid incoming: document revision stored");

  // Issue A: no local row + valid incoming revision
  await reset();
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 7 }] }, 999);
  const noLocalValidRow = await db.settings.get(SETTINGS_ID);
  assert((noLocalValidRow as any)?.language === "en", "no local + valid incoming: incoming applied");
  assert((noLocalValidRow as any)?.serverRevision === 7, "no local + valid incoming: document revision stored");

  // Issue A: no local row + invalid incoming revision
  await reset();
  await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 }] }, 999);
  const noLocalInvalidRow = await db.settings.get(SETTINGS_ID);
  assert((noLocalInvalidRow as any)?.serverRevision !== 999, "no local + invalid incoming: global cursor not written as settings revision");

  // The same invalid-revision rule applies to selective entity snapshots.
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "fr", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 0 } as any);
  await applySnapshotEntity("settings", [{ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced" }]);
  const selectiveInvalidRow = await db.settings.get(SETTINGS_ID);
  assert((selectiveInvalidRow as any)?.language === "fr", "selective missing revision: local language preserved");


  // Publication recovery: row reads and one event channel fail transiently.
  await reset();
  const originalWindow = (globalThis as any).window;
  const originalGet = (db.settings as any).get;
  let settingsReadCount = 0;
  let failSettingsDispatchOnce = true;
  const dispatched: string[] = [];
  const publishedLanguages: string[] = [];
  (globalThis as any).window = {
    localStorage: { setItem() {} },
    dispatchEvent(event: Event) {
      if (event.type === SETTINGS_EVENT && failSettingsDispatchOnce) {
        failSettingsDispatchOnce = false;
        throw new Error("transient settings event failure");
      }
      dispatched.push(event.type);
      if (event.type === SETTINGS_EVENT) publishedLanguages.push((event as CustomEvent<any>).detail?.language);
      return true;
    },
  };
  (db.settings as any).get = async function (id: string) {
    settingsReadCount++;
    if (settingsReadCount === 2) throw new Error("transient settings read failure");
    return originalGet.call(this, id);
  };
  try {
    await applySnapshot({ settings: [{ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating", syncStatus: "synced", serverRevision: 12 }] }, 15);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const published = getCachedSettings();
    assert((await db.settings.get(SETTINGS_ID) as any)?.language === "ar", "publication recovery: final database row is Arabic");
    assert(published?.language === "ar", "publication recovery: cache matches accepted row");
    assert(dispatched.filter((event) => event === SETTINGS_EVENT).length === 1, "publication recovery: failed settings event retried once");
    assert(dispatched.filter((event) => event === RVB_UI_PREFERENCES_EVENT).length === 1, "publication recovery: successful RVB event is not duplicated");
    await reset();
    dispatched.length = 0;
    publishedLanguages.length = 0;
    await db.settings.put({ id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 12 } as any);
    await finalizeSnapshotMigration(15);
    assert(publishedLanguages.at(-1) === "ar", "snapshot migration finalization publishes canonical settings");
  } finally {
    (db.settings as any).get = originalGet;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
  }

  console.log("P2.1 settings snapshot tests completed.");
}

main().catch((e) => {
  console.error("TEST ERROR:", e);
  process.exitCode = 1;
});
