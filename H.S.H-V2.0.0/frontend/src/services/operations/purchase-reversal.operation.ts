import { db } from "../../lib/database/db";
import { supplierRepository } from "../../repositories/supplier.repository";
import { productRepository } from "../../repositories/product.repository";
import { purchaseRepository } from "../../repositories/purchase.repository";
import { runDatabaseTransaction } from "./database-transaction";

export class PurchaseReversalOperation {
  async delete(purchaseId: string) {
    const stockTransitions = new Map<string, { productName: string; previousQuantity: number; quantity: number }>();
    const result = await runDatabaseTransaction(async () => {
      const purchase = await purchaseRepository.getById(purchaseId);

      if (!purchase) {
        throw new Error("Purchase not found.");
      }

      const supplier = await db.suppliers.get(purchase.supplierId);

      if (!supplier) {
        throw new Error("Supplier not found.");
      }

      for (const item of purchase.items) {
        const product = await db.products.get(item.productId);

        if (!product) {
          throw new Error(`Product not found: ${item.productId}`);
        }

        if (
          product.quantity < item.quantity ||
          product.weightKg < item.weightKg
        ) {
          throw new Error(
            `Cannot reverse purchase inventory for product: ${item.productId}`,
          );
        }
      }

      if (supplier.balance < purchase.total) {
        throw new Error(
          "Cannot reverse purchase because supplier balance is insufficient.",
        );
      }

      const now = Date.now();

      for (const item of purchase.items) {
        const product = await db.products.get(item.productId);

        if (!product) {
          throw new Error(`Product not found: ${item.productId}`);
        }

        const quantity = product.quantity - item.quantity;
        const previous = stockTransitions.get(item.productId);
        stockTransitions.set(item.productId, {
          productName: product.name,
          previousQuantity: previous?.previousQuantity ?? product.quantity,
          quantity,
        });
        await productRepository.update(item.productId, {
          quantity,
          weightKg: product.weightKg - item.weightKg,
          updatedAt: now,
        } as any, { queueSync: false } as any);
      }

      await supplierRepository.update(purchase.supplierId, {
        balance: supplier.balance - purchase.total,
        updatedAt: now,
      } as any, { queueSync: false } as any);

      await purchaseRepository.delete(purchaseId);
    });
    try {
      const { notifyInventory } = await import("../notification-engine");
      for (const [productId, transition] of stockTransitions) {
        await notifyInventory({ ...transition, productId, eventId: `purchase-reversal:${purchaseId}` });
      }
    } catch {}
    return result;
  }
}

export const purchaseReversalOperation =
  new PurchaseReversalOperation();
