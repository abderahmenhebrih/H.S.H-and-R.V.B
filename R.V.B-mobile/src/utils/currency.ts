import { getCurrentLanguage, type Language } from "./date";

export function formatCurrency(amount: number, currency: string = "DA", language: Language = getCurrentLanguage()): string {
  if (typeof amount !== "number" || isNaN(amount)) return `0 ${currency}`;
  const locale = language === "fr" ? "fr-FR" : language === "ar" ? "ar-DZ-u-nu-latn" : "en-GB";
  try {
    // Keep raw currency code, not relying on Intl currency (DA not standard)
    const formatted = new Intl.NumberFormat(locale, { minimumFractionDigits: 0, maximumFractionDigits: 0, numberingSystem: "latn" }).format(amount);
    return `${formatted} ${currency}`;
  } catch {
    return `${amount.toLocaleString(locale, { maximumFractionDigits: 0 })} ${currency}`;
  }
}

export function parseAmountInput(input: string): number | null {
  if (!input || !input.trim()) return null;
  const normalized = input.trim().replace(/\s/g, "").replace(",", ".");
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return n;
}
