import { db } from "../../lib/database/db";
import { saleService } from "../sale.service";
import { runDatabaseTransaction } from "./database-transaction";
import { productRepository } from "../../repositories/product.repository";
import { customerRepository } from "../../repositories/customer.repository";
import { roundMoney } from "../../lib/money";

export class SaleOperation {
  async create(input: {
    customerId: string;
    date: number;
    items: Parameters<typeof saleService.create>[0]["items"];
    total: number;
  }) {
    const stockTransitions = new Map<string, { productName: string; previousQuantity: number; quantity: number }>();
    const sale = await runDatabaseTransaction(async () => {
      const customer = await db.customers.get(input.customerId);

      if (!customer) {
        throw new Error("Customer not found.");
      }

      if (!Number.isFinite(input.total) || input.total < 0) {
        throw new Error("Sale total must be a finite number >= 0.");
      }
      if (!Number.isFinite(input.date)) {
        throw new Error("Sale date must be a valid finite timestamp.");
      }

      if (input.items.length === 0) {
        throw new Error("A sale must contain at least one item.");
      }

      let canonicalTotal = 0;
      for (const item of input.items) {
        if (!Number.isFinite(item.quantity) || !Number.isInteger(item.quantity) || item.quantity <= 0) {
          throw new Error(`Invalid item quantity: ${item.productId}`);
        }
        if (!Number.isFinite(item.weightKg) || item.weightKg < 0) {
          throw new Error(`Invalid item weightKg: ${item.productId}`);
        }
        if (!Number.isFinite(item.price) || item.price < 0) {
          throw new Error(`Invalid item price: ${item.productId}`);
        }
        if (!Number.isFinite(item.total) || item.total < 0) {
          throw new Error(`Invalid item total: ${item.productId}`);
        }
        const expected = roundMoney(item.weightKg * item.price);
        if (Math.abs(item.total - expected) > 0.005) {
          throw new Error(`Item total mismatch for ${item.productId}: expected ${expected}, got ${item.total}`);
        }
        canonicalTotal = roundMoney(canonicalTotal + expected);
      }
      if (Math.abs(input.total - canonicalTotal) > 0.005) {
        throw new Error(`Sale total mismatch: expected ${canonicalTotal}, got ${input.total}`);
      }

      if (!Number.isFinite(customer.balance)) {
        throw new Error("Customer balance corrupted.");
      }

      for (const item of input.items) {
        const product = await db.products.get(item.productId);

        if (!product) {
          throw new Error(`Product not found: ${item.productId}`);
        }
        if (!Number.isFinite(product.quantity) || !Number.isFinite(product.weightKg)) {
          throw new Error(`Product balance corrupted: ${item.productId}`);
        }

        if (product.quantity < item.quantity) {
          throw new Error(
            `Insufficient product quantity: ${item.productId}`,
          );
        }

        if (product.weightKg < item.weightKg) {
          throw new Error(
            `Insufficient product weight: ${item.productId}`,
          );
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
        } as any, { queueSync: false } as any);
      }

      const sale = await saleService.create({
        customerId: input.customerId,
        date: input.date,
        items: input.items,
        total: canonicalTotal,
      });

      await customerRepository.update(input.customerId, {
        balance: roundMoney(customer.balance + canonicalTotal),
      } as any, { queueSync: false } as any);

      return sale;
    }) as any;

    // Post-commit notification — must NOT run inside Dexie transaction
    // to avoid "Transaction committed too early" (Dexie forbids awaiting
    // non-Dexie async work like dynamic imports inside transaction).
    try {
      const { notifySalePurchase } = await import("../notification-engine");
      const settings: any = await (await import("../settings.service")).settingsService.get();
      await notifySalePurchase({ id: (sale as any).id, type: "sale", total: (sale as any).total, currency: settings?.currency ?? "DA" });
    } catch {
      // Notification failure must not rollback already-committed financial transaction
    }
    try {
      const { notifyInventory } = await import("../notification-engine");
      for (const [productId, transition] of stockTransitions) {
        await notifyInventory({ ...transition, productId, eventId: (sale as any).id });
      }
    } catch {}

    return sale;
  }
}

export const saleOperation = new SaleOperation();
