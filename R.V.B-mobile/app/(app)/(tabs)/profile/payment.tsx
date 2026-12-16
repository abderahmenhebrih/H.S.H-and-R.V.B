import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Input } from "@/components/common/Input";
import { Button } from "@/components/common/Button";
import { Loading } from "@/components/common/Loading";
import { getWorkerPortal, createPaymentRequest, getConfig } from "@/services/worker.service";
import { formatCurrency, parseAmountInput } from "@/utils/currency";
import { useRouter } from "expo-router";
import { useLanguage } from "@/i18n";

export default function PaymentRequestScreen() {
  const router = useRouter();
  const { t, isRTL: rtl } = useLanguage();
  const [credit, setCredit] = useState<number | null>(null);
  const [currency, setCurrency] = useState("DA");
  const [amountStr, setAmountStr] = useState("");
  const [description, setDescription] = useState("");
  const [loadingCredit, setLoadingCredit] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [w, c] = await Promise.all([getWorkerPortal(), getConfig().catch(() => ({ currency: "DA" } as any))]);
        setCredit(w.worker.balance);
        setCurrency(c.currency || "DA");
      } catch {
        setError("selfServiceForms.loadCreditFailed");
      } finally {
        setLoadingCredit(false);
      }
    })();
  }, []);

  const amount = parseAmountInput(amountStr);

  const validate = (): string | null => {
    if (amount === null || !Number.isFinite(amount)) return t("selfServiceForms.validAmount", "Enter a valid amount");
    if (amount <= 0) return t("selfServiceForms.amountPositive", "Amount must be greater than 0");
    if (credit !== null && amount > credit) return t("selfServiceForms.paymentLimit", "Amount must be ≤ current credit ({credit})").replace("{credit}", formatCurrency(credit, currency));
    return null;
  };

  const handleSubmit = async () => {
    const v = validate();
    if (v) {
      setError(v);
      return;
    }
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await createPaymentRequest(amount!, description.trim() || undefined);
      Alert.alert(t("selfServiceForms.success", "Success"), t("selfServiceForms.paymentSubmitted", "Payment request submitted for review."), [{ text: t("selfServiceForms.ok", "OK"), onPress: () => router.back() }]);
      setAmountStr("");
      setDescription("");
    } catch (e: any) {
      const code = e?.code;
      if (code === "RVB_PAYMENT_EXCEEDS_CREDIT") setError(t("selfServiceForms.amountExceedsCredit", "Amount exceeds current credit ({credit})").replace("{credit}", credit !== null ? formatCurrency(credit, currency) : ""));
      else if (code === "RVB_AMOUNT_REQUIRED") setError(t("selfServiceForms.amountRequired", "Amount is required and must be greater than 0"));
      else setError(t("selfServiceForms.paymentFailed", "Failed to submit request"));
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingCredit) return <Loading message={t("selfServiceForms.loadingCredit", "Loading credit...")} />;

  return (
    <Screen padded scroll>
      <Text style={[styles.title, rtl && { textAlign: "right" }]}>{t("selfServiceForms.paymentTitle", "Payment request")}</Text>
      <Text style={[styles.subtitle, rtl && { textAlign: "right" }]}>{t("selfServiceForms.paymentSubtitle", "Request a payment from your credit. The backend validates the amount against your current credit.")}</Text>

      <View style={styles.card}>
        <Text style={[styles.label, rtl && { textAlign: "right" }]}>{t("selfServiceForms.currentCredit", "Current credit")}</Text>
        <Text style={[styles.credit, rtl && { textAlign: "right" }]}>{credit !== null ? formatCurrency(credit, currency) : "-"}</Text>
        <Text style={[styles.hint, rtl && { textAlign: "right" }]}>{t("selfServiceForms.paymentExample", "Example: credit 50,000 → request 20,000 or 50,000 allowed; 50,001 rejected")}</Text>
      </View>

      <View style={styles.form}>
        <Input label={t("selfServiceForms.amountLabel", "Amount ({currency})").replace("{currency}", currency)} value={amountStr} onChangeText={setAmountStr} placeholder={t("selfServiceForms.amountPlaceholder", "Enter amount")} autoCapitalize="none" />
        <Input label={t("selfServiceForms.descriptionOptional", "Description (optional)")} value={description} onChangeText={setDescription} placeholder={t("selfServiceForms.reasonRequiredPlaceholder", "Reason (if required)")} />
        {error ? <Text style={styles.error}>{error.startsWith("selfServiceForms.") ? t(error) : error}</Text> : null}
        <Button title={t("selfServiceForms.submitPayment", "Submit payment request")} onPress={handleSubmit} loading={submitting} disabled={submitting} />
        <Text style={styles.hint}>{t("selfServiceForms.paymentBalanceHint", "Do not subtract balance locally. Balance changes only after management accepts.")}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: "800", color: "#0F172A" },
  subtitle: { marginTop: 6, color: "#64748B", fontSize: 13 },
  card: { marginTop: 16, backgroundColor: "#fff", borderRadius: 12, padding: 16, borderWidth: 1, borderColor: "#E2E8F0" },
  label: { fontSize: 11, color: "#64748B", fontWeight: "600", textTransform: "uppercase" },
  credit: { marginTop: 4, fontSize: 18, fontWeight: "800", color: "#0F766E" },
  form: { marginTop: 16, backgroundColor: "#fff", borderRadius: 12, padding: 16, borderWidth: 1, borderColor: "#E2E8F0" },
  error: { color: "#DC2626", textAlign: "center", marginBottom: 8, fontSize: 13 },
  hint: { marginTop: 8, color: "#94A3B8", fontSize: 11, textAlign: "center" },
});
