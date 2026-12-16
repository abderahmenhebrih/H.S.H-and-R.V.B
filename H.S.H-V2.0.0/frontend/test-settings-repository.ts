import "fake-indexeddb/auto";
import { db } from "./src/lib/database/db";
import { settingsRepository } from "./src/repositories/settings.repository";
import { settingsService } from "./src/services/settings.service";
import type { Settings } from "./src/types/settings/settings";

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
  await reset();

  const baseSettings: Settings = {
    language: "en",
    currency: "DA",
    customerTypes: [],
    workerPositions: [],
    vehicleTypes: [],
    expenseTypes: [],
    navigationStyle: "floating",
  };

  // 1. Missing revision metadata
  await settingsRepository.save({ ...baseSettings, language: "fr" });
  let ops = await db.syncOperations.toArray();
  assert(ops.length === 1, "missing-meta: one op created");
  assert(ops[0].baseRevision === 0, "missing-meta: baseRevision 0");
  assert((ops[0].payload as any).language === "fr", "missing-meta: language fr");

  // 2. Normal save with global meta
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await settingsRepository.save({ ...baseSettings, language: "ar" });
  ops = await db.syncOperations.toArray();
  assert(ops.length === 1, "normal: one op");
  assert(ops[0].baseRevision === 5, "normal: baseRevision from global meta");

  // 3. Existing row serverRevision takes precedence
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 5 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.settings.put({ id: SETTINGS_ID, ...baseSettings, language: "en", serverRevision: 10, syncStatus: "synced" } as any);
  await settingsRepository.save({ ...baseSettings, language: "fr" });
  ops = await db.syncOperations.toArray();
  assert(ops.length === 1, "row-rev: one op");
  assert(ops[0].baseRevision === 10, "row-rev: baseRevision from row serverRevision");
  assert((ops[0] as any).basePayload.language === "en", "row-rev: settings operation captures merge base");

  // 4. Two consecutive saves coalesce
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 7 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await settingsRepository.save({ ...baseSettings, language: "fr" });
  await settingsRepository.save({ ...baseSettings, language: "ar" });
  ops = await db.syncOperations.toArray();
  assert(ops.length === 1, "two-saves: coalesced to one");
  assert((ops[0].payload as any).language === "ar", "two-saves: latest language preserved");

  // 5. Five rapid saves
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 7 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  for (const lang of ["fr", "ar", "en", "fr", "ar"] as const) {
    await settingsRepository.save({ ...baseSettings, language: lang });
  }
  ops = await db.syncOperations.toArray();
  assert(ops.length === 1, "five-saves: coalesced to one");
  assert((ops[0].payload as any).language === "ar", "five-saves: latest preserved");

  // 6. Coalescing with unrelated pending ops
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 7 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.syncOperations.add({
    operationId: "cust-op",
    entity: "customer",
    entityId: "cust-1",
    operation: "update",
    payload: { id: "cust-1", name: "X" },
    createdAt: Date.now(),
    synced: false,
    attempts: 0,
    baseRevision: 7,
    clientId: "test-client",
    status: "pending",
  } as any);
  await settingsRepository.save({ ...baseSettings, language: "fr" });
  const allOps = await db.syncOperations.toArray();
  const settingsOps = allOps.filter((o: any) => o.entity === "settings");
  const customerOps = allOps.filter((o: any) => o.entity === "customer");
  assert(settingsOps.length === 1, "unrelated: settings one op");
  assert(customerOps.length === 1, "unrelated: customer op preserved");

  // 7. Claimed (in_flight) op protection
  await reset();
  await db.syncMeta.put({ key: "serverRevision", value: 7 });
  await db.syncMeta.put({ key: "clientId", value: "test-client" });
  await db.syncOperations.add({
    operationId: "settings-inflight",
    entity: "settings",
    entityId: SETTINGS_ID,
    operation: "upsert",
    payload: { id: SETTINGS_ID, language: "en" },
    createdAt: Date.now(),
    synced: false,
    attempts: 0,
    baseRevision: 7,
    clientId: "test-client",
    status: "in_flight",
  } as any);
  await settingsRepository.save({ ...baseSettings, language: "ar" });
  const claimedOps = await db.syncOperations.toArray();
  const inflight = claimedOps.filter((o: any) => o.status === "in_flight");
  const pending = claimedOps.filter((o: any) => o.status === "pending");
  assert(inflight.length === 1, "claimed: in_flight preserved");
  assert(pending.length === 1, "claimed: new pending created");
  assert((pending[0] as any).dependsOnOperationId === "settings-inflight", "claimed: dependency preserved");
  assert((pending[0] as any).payload.language === "ar", "claimed: latest value preserved");

  // 8. A new local profile uses in-memory defaults without queueing a server mutation.
  await reset();
  const initialDefaults = await settingsService.loadCanonicalSettings();
  assert(initialDefaults.language === "en", "startup-default: default language returned");
  assert(!(await db.settings.get(SETTINGS_ID)), "startup-default: no synthetic settings row");
  assert((await db.syncOperations.toArray()).length === 0, "startup-default: no synthetic outbox operation");

  // 9. A first language save during the legacy lookup wins the loader recheck.
  await reset();
  const originalGet = settingsRepository.get.bind(settingsRepository);
  let releaseFirstRead!: () => void;
  let firstReadStarted!: () => void;
  let firstRead = true;
  const firstStarted = new Promise<void>((resolve) => { firstReadStarted = resolve; });
  const firstReadGate = new Promise<void>((resolve) => { releaseFirstRead = resolve; });
  (settingsRepository as any).get = async () => {
    if (firstRead) {
      firstRead = false;
      firstReadStarted();
      await firstReadGate;
      return undefined;
    }
    return originalGet();
  };
  try {
    const loading = settingsService.loadCanonicalSettings();
    await firstStarted;
    await settingsRepository.save({ ...baseSettings, language: "ar" });
    releaseFirstRead();
    const loaded = await loading;
    const finalRow = await originalGet();
    assert(loaded.language === "ar", "startup-loader: returns concurrent user language");
    assert((finalRow as any)?.language === "ar", "startup-loader: does not overwrite Arabic");
  } finally {
    releaseFirstRead();
    (settingsRepository as any).get = originalGet;
  }

  // 10. Legacy-navigation repair merges into the latest row instead of saving its stale read.
  await reset();
  await db.settings.put({ id: SETTINGS_ID, language: "en", currency: "DA", customerTypes: [], workerPositions: [], vehicleTypes: [], expenseTypes: [], syncStatus: "synced", serverRevision: 5 } as any);
  const originalRepair = settingsRepository.repairNavigationStyle.bind(settingsRepository);
  let releaseRepair!: () => void;
  let repairEntered!: () => void;
  const repairEnteredPromise = new Promise<void>((resolve) => { repairEntered = resolve; });
  const repairGate = new Promise<void>((resolve) => { releaseRepair = resolve; });
  (settingsRepository as any).repairNavigationStyle = async (style: Settings["navigationStyle"]) => {
    repairEntered();
    await repairGate;
    return originalRepair(style);
  };
  try {
    const loading = settingsService.loadCanonicalSettings();
    await repairEnteredPromise;
    await settingsRepository.save({ ...baseSettings, language: "ar" });
    releaseRepair();
    const loaded = await loading;
    const finalRow = await db.settings.get(SETTINGS_ID);
    assert(loaded.language === "ar", "navigation-repair-race: loader returns latest user language");
    assert((finalRow as any)?.language === "ar", "navigation-repair-race: repair preserves latest user language");
    assert((finalRow as any)?.navigationStyle === "floating", "navigation-repair-race: legacy navigation is repaired");
  } finally {
    releaseRepair();
    (settingsRepository as any).repairNavigationStyle = originalRepair;
  }

  // 11. Stale-conflict rebase merges only fields changed from the saved base.
  await reset();
  const serverBase: any = { language: "en", currency: "$", customerTypes: ["Remote"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" };
  const localIntent: any = { id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: ["Old"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" };
  await db.settings.put({ ...serverBase, id: SETTINGS_ID, language: "ar", currency: "DA", customerTypes: ["Old"], serverRevision: 125, syncStatus: "pending" } as any);
  await db.syncOperations.add({ operationId: "settings-successor-merge", entity: "settings", entityId: SETTINGS_ID, operation: "upsert", payload: localIntent, basePayload: { ...baseSettings, language: "en", currency: "DA", customerTypes: ["Old"] }, createdAt: Date.now(), synced: false, attempts: 0, baseRevision: 100, clientId: "test-client", status: "pending" } as any);
  const rebased = await settingsRepository.rebaseAfterStaleConflict(localIntent, 150, serverBase, { ...baseSettings, language: "en", currency: "DA", customerTypes: ["Old"] });
  const rebasedRow = await db.settings.get(SETTINGS_ID);
  const rebasedOp = await db.syncOperations.where("operationId").equals("settings-successor-merge").first();
  assert((rebased?.settings as any)?.language === "ar", "stale-rebase: local changed language preserved");
  assert((rebasedRow as any)?.currency === "$", "stale-rebase: remote unchanged currency retained");
  assert(JSON.stringify((rebasedRow as any)?.customerTypes) === JSON.stringify(["Remote"]), "stale-rebase: remote unrelated settings retained");
  assert((rebasedOp as any)?.baseRevision === 150, "stale-rebase: pending successor uses document revision");
  assert(JSON.stringify((rebasedOp as any)?.basePayload) === JSON.stringify(serverBase), "stale-rebase: server base retained for future conflict resolution");

  // 12. A second stale snapshot can rebase an already-created successor again.
  const secondServerBase: any = { language: "en", currency: "€", customerTypes: ["Remote 2"], workerPositions: [], vehicleTypes: [], expenseTypes: [], navigationStyle: "floating" };
  const rebasedAgain = await settingsRepository.rebaseAfterStaleConflict(
    localIntent,
    160,
    secondServerBase,
    (rebasedOp as any)?.basePayload,
  );
  const finalRebaseRow = await db.settings.get(SETTINGS_ID);
  assert(!!rebasedAgain, "stale-rebase: second rebase returns row");
  assert((finalRebaseRow as any)?.serverRevision === 160, "stale-rebase: second document revision accepted");
  assert((finalRebaseRow as any)?.language === "ar" && (finalRebaseRow as any)?.currency === "€", "stale-rebase: local language and newest remote fields converge");

  console.log("All settings repository tests completed.");
}

main().catch((e) => {
  console.error("TEST ERROR:", e);
  process.exitCode = 1;
});
