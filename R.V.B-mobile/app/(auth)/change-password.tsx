import React, { useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Input } from "@/components/common/Input";
import { Button } from "@/components/common/Button";
import { useAuthStore } from "@/stores/auth-store";
import { useLanguage } from "@/i18n";

export default function ChangePasswordScreen() {
  const { changePassword, isLoading, account } = useAuthStore();
  const { t, isRTL: rtl } = useLanguage();
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [confirmPassword, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSubmit = async () => {
    setError(null);
    setSuccess(null);
    if (!currentPassword) {
      setError(t("changePasswordScreen.currentRequired", "Current password is required"));
      return;
    }
    if (!newPassword || newPassword.length < 8) {
      setError(t("changePasswordScreen.newMinLength", "New password must be at least 8 characters"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("changePasswordScreen.passwordMismatch", "Passwords do not match"));
      return;
    }
    try {
      await changePassword(currentPassword, newPassword, confirmPassword);
      setSuccess(t("changePasswordScreen.changed", "Password changed. Continuing..."));
      // router will auto-redirect via gate to onboarding or app
    } catch {
      setError(t("changePasswordScreen.failed", "Failed to change password"));
    }
  };

  return (
    <Screen scroll padded>
      <View style={styles.header}>
        <Text style={[styles.title, rtl && { textAlign: "right" }]}>{t("changePasswordScreen.title", "Change password")}</Text>
        <Text style={[styles.subtitle, rtl && { textAlign: "right" }]}>{t("changePasswordScreen.subtitle", "You must change your password before continuing.")}</Text>
        {account ? <Text style={styles.account}>{account.tag} — {t(`roles.${account.role}`, account.role)}</Text> : null}
      </View>
      <View style={styles.card}>
        <Input label={t("changePasswordScreen.currentLabel", "Current password")} value={currentPassword} onChangeText={setCurrent} placeholder={t("changePasswordScreen.currentPlaceholder", "Current password")} secureTextEntry />
        <Input label={t("changePasswordScreen.newLabel", "New password")} value={newPassword} onChangeText={setNew} placeholder={t("changePasswordScreen.newPlaceholder", "At least 8 characters")} secureTextEntry />
        <Input label={t("changePasswordScreen.confirmLabel", "Confirm new password")} value={confirmPassword} onChangeText={setConfirm} placeholder={t("changePasswordScreen.confirmPlaceholder", "Confirm new password")} secureTextEntry />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {success ? <Text style={styles.success}>{success}</Text> : null}
        <Button title={t("changePasswordScreen.update", "Update password")} onPress={handleSubmit} loading={isLoading} />
        <Text style={styles.hint}>{t("changePasswordScreen.cannotBypass", "You cannot bypass this step.")}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { marginBottom: 16, alignItems: "center" },
  title: { fontSize: 20, fontWeight: "800", color: "#0F172A" },
  subtitle: { marginTop: 6, color: "#64748B", textAlign: "center" },
  account: { marginTop: 6, color: "#0F766E", fontWeight: "600" },
  card: { backgroundColor: "#fff", borderRadius: 16, padding: 20, borderWidth: 1, borderColor: "#E2E8F0" },
  error: { color: "#DC2626", textAlign: "center", marginBottom: 8 },
  success: { color: "#059669", textAlign: "center", marginBottom: 8 },
  hint: { marginTop: 12, color: "#94A3B8", fontSize: 11, textAlign: "center" },
});
