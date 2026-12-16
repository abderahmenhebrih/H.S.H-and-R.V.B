import "fake-indexeddb/auto";
import { db } from "./src/lib/database/db";
import { notifyInventory } from "./src/services/notification-engine";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function main() {
  await db.delete();
  await db.open();
  await db.notifications.clear();
  await db.settings.clear();
  await db.syncOperations.clear();
  await db.syncMeta.clear();

  await notifyInventory({ productId: "p-out", productName: "Chicken A", previousQuantity: 1, quantity: 0, eventId: "sale-1" });
  await notifyInventory({ productId: "p-restored", productName: "Chicken B", previousQuantity: 0, quantity: 12, eventId: "purchase-1" });
  await notifyInventory({ productId: "p-no-transition", productName: "Chicken C", previousQuantity: 5, quantity: 12, eventId: "purchase-2" });

  const rows = await db.notifications.toArray();
  const outOfStock = rows.find((n: any) => n.sourceEventId === "inventory:p-out:sale-1:out-of-stock");
  const restored = rows.find((n: any) => n.sourceEventId === "inventory:p-restored:purchase-1:restored");
  assert(outOfStock?.titleKey === "inventory.outOfStock", "zero-stock transition creates out-of-stock notification");
  assert(restored?.titleKey === "inventory.restored", "zero-to-positive transition creates restored notification");
  assert(rows.length === 2, "non-transition stock change does not create an inventory notification");

  await db.close();
  console.log("Inventory notification test passed.");
}

main().catch((error) => {
  console.error("Inventory notification test failed.");
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
