import React, { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, StyleSheet, RefreshControl, Pressable, Alert, TextInput, ScrollView } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Loading } from "@/components/common/Loading";
import { ErrorState } from "@/components/common/ErrorState";
import { Empty } from "@/components/common/Empty";
import { SearchField } from "@/components/common/SearchField";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/common/Button";
import { AppModal, ConfirmModal } from "@/components/common/Modal";
import { useTheme } from "@/theme/useTheme";
import { getAccounts, createAccount, archiveAccount, reactivateAccount, getLinkable } from "@/services/management.service";
import { api } from "@/api/client";
import { useLanguage } from "@/i18n";

export default function AccountsScreen() {
  const { theme } = useTheme();
  const { t, isRTL: rtl } = useLanguage();
  const [accounts, setAccounts] = useState<any[]>([]);
  const [filtered, setFiltered] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState<any | null>(null);
  const [form, setForm] = useState({ tag: "", displayName: "", role: "worker", password: "", confirmPassword: "", linkedEntityType: "", linkedEntityId: "" });
  const [linkables, setLinkables] = useState<any[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [pwdForm, setPwdForm] = useState({ password: "", confirmPassword: "" });

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await getAccounts();
      setAccounts(data);
      setFiltered(data);
    } catch (e: any) {
      if (e?.code === "RVB_FORBIDDEN") setError("accountsPage.forbidden");
      else setError("accountsPage.couldNotLoad");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!search.trim()) setFiltered(accounts);
    else {
      const s = search.toLowerCase();
      setFiltered(accounts.filter((a) => a.tag?.toLowerCase().includes(s) || a.displayName?.toLowerCase().includes(s) || a.role?.includes(s)));
    }
  }, [search, accounts]);

  // Supervisor links to a Worker (canonical supervisor → worker mapping).
  const linkEntityType = form.role === "supervisor" ? "worker" : form.role;
  useEffect(() => {
    if (form.role === "worker" || form.role === "supplier" || form.role === "customer" || form.role === "supervisor") {
      getLinkable(linkEntityType as any).then(setLinkables).catch(() => setLinkables([]));
    } else setLinkables([]);
  }, [form.role, linkEntityType]);

  const handleCreate = async () => {
    if (!form.tag.trim() || !form.displayName.trim() || !form.role.trim() || !form.password.trim()) {
      Alert.alert(t("accountsPage.invalid", "Invalid"), t("accountsPage.requiredFields", "Tag, display name, role and password are required"));
      return;
    }
    if (form.password !== form.confirmPassword) {
      Alert.alert(t("accountsPage.invalid", "Invalid"), t("accountsPage.passwordMismatch", "Passwords do not match"));
      return;
    }
    const needsLink = form.role === "worker" || form.role === "supplier" || form.role === "customer" || form.role === "supervisor";
    if (needsLink && !form.linkedEntityId) {
      Alert.alert(t("accountsPage.invalid", "Invalid"), t("accountsPage.linkedRequired", "A linked entity is required for this role"));
      return;
    }
    setSubmitting(true);
    try {
      await createAccount({
        tag: form.tag.trim(),
        displayName: form.displayName.trim(),
        role: form.role as any,
        password: form.password,
        confirmPassword: form.confirmPassword,
        ...(form.linkedEntityId ? { linkedEntityType: linkEntityType, linkedEntityId: form.linkedEntityId } : {}),
      });
      setShowCreate(false);
      setForm({ tag: "", displayName: "", role: "worker", password: "", confirmPassword: "", linkedEntityType: "", linkedEntityId: "" });
      load();
      Alert.alert(t("accountsPage.success", "Success"), t("accountsPage.created", "Account created"));
    } catch {
      Alert.alert(t("accountsPage.failed", "Failed"), t("accountsPage.createFailed", "Create failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async (acc: any) => {
    Alert.alert(t("accountsPage.archiveTitle", "Archive account"), t("accountsPage.archiveConfirm", "Archive @{tag}?").replace("{tag}", String(acc.tag)), [
      { text: t("accountsPage.cancel", "Cancel"), style: "cancel" },
      {
        text: t("accountsPage.archiveButton", "Archive"),
        style: "destructive",
        onPress: async () => {
          try {
            await archiveAccount(acc.id);
            Alert.alert(t("accountsPage.archived", "Account archived"));
            load();
          } catch {
            Alert.alert(t("accountsPage.failed", "Failed"), t("accountsPage.archiveFailed", "Archive failed"));
          }
        },
      },
    ]);
  };
  const handleReactivate = async (acc: any) => {
    try {
      await reactivateAccount(acc.id);
      Alert.alert(t("accountsPage.reactivated", "Account reactivated"));
      load();
    } catch {
      Alert.alert(t("accountsPage.failed", "Failed"), t("accountsPage.reactivateFailed", "Reactivate failed"));
    }
  };
  const handleSetPassword = async () => {
    if (!selected) return;
    if (!pwdForm.password || pwdForm.password !== pwdForm.confirmPassword) {
      Alert.alert(t("accountsPage.invalid", "Invalid"), t("accountsPage.passwordMismatch", "Passwords do not match"));
      return;
    }
    try {
      await api.post(`/api/rvb/accounts/${selected.id}/set-initial-password`, { password: pwdForm.password, confirmPassword: pwdForm.confirmPassword });
      Alert.alert(t("accountsPage.success", "Success"), t("accountsPage.passwordSet", "Password set"));
      setShowPassword(false);
      setPwdForm({ password: "", confirmPassword: "" });
      load();
    } catch {
      Alert.alert(t("accountsPage.failed", "Failed"), t("accountsPage.setPasswordFailed", "Set password failed"));
    }
  };

  if (loading) return <Loading message={t("accountsPage.loading", "Loading accounts...")} />;
  if (error && accounts.length === 0) return <ErrorState title={t("accountsPage.couldNotLoad", "Could not load accounts")} message={t(error)} onRetry={load} />;

  return (
    <Screen padded={false}>
      <View style={[styles.header, { backgroundColor: theme.colors.background, padding: 16 }]}>
        <Text style={[styles.title, { color: theme.colors.text }, rtl && { textAlign: "right" }]}>{t("accountsPage.title", "Accounts & access")}</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }, rtl && { textAlign: "right" }]}>{t("accountsPage.subtitle", "{count} accounts • @tag is immutable").replace("{count}", String(accounts.length))}</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
          <View style={{ flex: 1 }}>
            <SearchField value={search} onChangeText={setSearch} placeholder={t("accountsPage.search", "Search by @tag, name or role")} />
          </View>
          <Button title={t("accountsPage.newButton", "+ New")} onPress={() => setShowCreate(true)} />
        </View>
      </View>
      {error ? (
        <View style={{ margin: 16 }}>
          <ErrorState title={t("accountsPage.error", "Error")} message={t(error)} onRetry={load} />
        </View>
      ) : null}
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: 16, paddingTop: 0 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        ListEmptyComponent={<Empty title={t("accountsPage.noAccounts", "No accounts")} message={search ? t("accountsPage.noMatchingAccounts", "No matching accounts") : t("accountsPage.noAccountsFound", "No accounts found")} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => setSelected(item)} style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }, theme.shadows.xs]}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={[styles.name, { color: theme.colors.text }]}>{item.displayName}</Text>
              <StatusBadge status={item.status} />
            </View>
            <Text style={[styles.tag, { color: theme.colors.primary }]}>@{item.tag}</Text>
            <Text style={[styles.role, { color: theme.colors.textSecondary }]}>{t(`roles.${item.role}`, item.role)} • {t("profile.onboarding", "Onboarding").toLowerCase()} {t(`common.statuses.${String(item.onboardingStatus || "").toLowerCase()}`, String(item.onboardingStatus || ""))}</Text>
            {item.linkedEntityType ? (
              <Text style={[styles.linked, { color: theme.colors.textSecondary }]}>{t("accountsPage.linked", "Linked")}: {t(`roles.${item.linkedEntityType}`, item.linkedEntityType)} {item.linkedEntityDisplayName || item.linkedEntityId?.slice(0, 8) || "-"}</Text>
            ) : (
              <Text style={[styles.linked, { color: theme.colors.textTertiary }]}>{t("accountsPage.noLinkedEntity", "No linked entity")}</Text>
            )}
            <Text style={[styles.meta, { color: theme.colors.textTertiary }]}>{t("accountsPage.mustChangePassword", "Must change password")}: {item.mustChangePassword ? t("accountsPage.yes", "Yes") : t("accountsPage.no", "No")}</Text>
          </Pressable>
        )}
      />
      {/* Create Modal */}
      <AppModal visible={showCreate} onClose={() => setShowCreate(false)} title={t("accountsPage.createTitle", "New account")}>
        <ScrollView contentContainerStyle={{ gap: 12 }}>
          <TextInput placeholder={t("accountsPage.tagPlaceholder", "@tag (immutable)")} value={form.tag} onChangeText={(v) => setForm({ ...form, tag: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} autoCapitalize="none" testID="account-create-tag" />
          <TextInput placeholder={t("accountsPage.displayNamePlaceholder", "Display name")} value={form.displayName} onChangeText={(v) => setForm({ ...form, displayName: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="account-create-displayName" />
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            {(["worker", "supplier", "customer", "supervisor", "manager"] as const).map((r) => (
              <Pressable key={r} onPress={() => setForm({ ...form, role: r })} style={[styles.chip, { borderColor: form.role === r ? theme.colors.primary : theme.colors.border, backgroundColor: form.role === r ? theme.colors.primarySoft : theme.colors.surface }]}>
                <Text style={[styles.chipText, { color: form.role === r ? theme.colors.primary : theme.colors.textSecondary }]}>{t(`roles.${r}`, r)}</Text>
              </Pressable>
            ))}
          </View>
          <TextInput placeholder={t("accountsPage.passwordPlaceholder", "Password")} value={form.password} onChangeText={(v) => setForm({ ...form, password: v })} secureTextEntry style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="account-create-password" />
          <TextInput placeholder={t("accountsPage.confirmPasswordPlaceholder", "Confirm password")} value={form.confirmPassword} onChangeText={(v) => setForm({ ...form, confirmPassword: v })} secureTextEntry style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="account-create-confirm" />
          {(form.role === "worker" || form.role === "supplier" || form.role === "customer" || form.role === "supervisor") && linkables.length > 0 ? (
            <View>
               <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t("accountsPage.linkableRequired", "Linkable {entityType} (required)").replace("{entityType}", t(`roles.${linkEntityType}`, linkEntityType))}</Text>
              <ScrollView style={{ maxHeight: 120, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, marginTop: 6 }}>
                {linkables.map((e) => (
                  <Pressable key={e.id} onPress={() => setForm({ ...form, linkedEntityId: e.id })} style={[styles.linkableRow, { backgroundColor: form.linkedEntityId === e.id ? theme.colors.primarySoft : theme.colors.surface }]}>
                    <Text style={[styles.linkableText, { color: theme.colors.text }]}>{e.name} • {e.phone}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}
          <Button title={submitting ? t("accountsPage.creating", "Creating...") : t("accountsPage.createButton", "Create account")} onPress={handleCreate} loading={submitting} testID="account-create-submit" />
          <Button title={t("accountsPage.cancel", "Cancel")} variant="secondary" onPress={() => setShowCreate(false)} />
        </ScrollView>
      </AppModal>
      {/* Detail Modal */}
      <AppModal visible={!!selected} onClose={() => setSelected(null)} title={selected ? `@${selected.tag}` : t("accountsPage.detailTitle", "Account")}>
        {selected ? (
          <View style={{ gap: 12 }}>
            <Text style={[styles.name, { color: theme.colors.text }]}>{selected.displayName}</Text>
            <Text style={[styles.tag, { color: theme.colors.primary }]}>@{selected.tag} ({t("accountsPage.immutable", "immutable")})</Text>
            <Text style={[styles.role, { color: theme.colors.textSecondary }]}>{t("accountsPage.roleLabel", "Role")}: {t(`roles.${selected.role}`, selected.role)}</Text>
            <Text style={[styles.linked, { color: theme.colors.textSecondary }]}>{t("accountsPage.statusLabel", "Status")}: {t(`common.statuses.${String(selected.status || "").toLowerCase()}`, String(selected.status || ""))}</Text>
            <Text style={[styles.linked, { color: theme.colors.textSecondary }]}>{t("accountsPage.onboardingLabel", "Onboarding")}: {t(`common.statuses.${String(selected.onboardingStatus || "").toLowerCase()}`, String(selected.onboardingStatus || ""))}</Text>
            <Text style={[styles.linked, { color: theme.colors.textSecondary }]}>{t("accountsPage.mustChangePassword", "Must change password")}: {selected.mustChangePassword ? t("accountsPage.yes", "Yes") : t("accountsPage.no", "No")}</Text>
            {selected.linkedEntityType ? <Text style={[styles.linked, { color: theme.colors.textSecondary }]}>{t("accountsPage.linked", "Linked")}: {t(`roles.${selected.linkedEntityType}`, selected.linkedEntityType)} {selected.linkedEntityDisplayName || selected.linkedEntityId}</Text> : null}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              {selected.status === "active" ? <Button title={t("accountsPage.archiveButton", "Archive")} variant="secondary" onPress={() => { setSelected(null); handleArchive(selected); }} /> : <Button title={t("accountsPage.reactivate", "Reactivate")} onPress={() => { setSelected(null); handleReactivate(selected); }} />}
              <Button title={t("accountsPage.setPassword", "Set password")} onPress={() => setShowPassword(true)} />
            </View>
            <Button title={t("accountsPage.close", "Close")} variant="secondary" onPress={() => setSelected(null)} />
          </View>
        ) : null}
      </AppModal>
      <AppModal visible={showPassword} onClose={() => setShowPassword(false)} title={t("accountsPage.setInitialPassword", "Set initial password")}>
        <View style={{ gap: 12 }}>
          <TextInput placeholder={t("accountsPage.newPassword", "New password")} value={pwdForm.password} onChangeText={(v) => setPwdForm({ ...pwdForm, password: v })} secureTextEntry style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="account-set-password" />
          <TextInput placeholder={t("accountsPage.confirmPasswordPlaceholder", "Confirm password")} value={pwdForm.confirmPassword} onChangeText={(v) => setPwdForm({ ...pwdForm, confirmPassword: v })} secureTextEntry style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="account-set-confirm" />
          <Button title={t("accountsPage.setPasswordButton", "Set password")} onPress={handleSetPassword} testID="account-set-submit" />
          <Button title={t("accountsPage.cancel", "Cancel")} variant="secondary" onPress={() => setShowPassword(false)} />
        </View>
      </AppModal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {},
  title: { fontSize: 18, fontWeight: "800" },
  subtitle: { fontSize: 12, marginTop: 4 },
  card: { borderRadius: 12, padding: 12, borderWidth: 1, marginBottom: 10 },
  name: { fontWeight: "700", fontSize: 15 },
  tag: { fontWeight: "600", marginTop: 2, fontSize: 13 },
  role: { fontSize: 12, marginTop: 2, textTransform: "capitalize" },
  linked: { fontSize: 12, marginTop: 6 },
  meta: { fontSize: 11, marginTop: 4 },
  input: { borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 13 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  chipText: { fontSize: 11, fontWeight: "600", textTransform: "capitalize" },
  linkableRow: { padding: 10, borderBottomWidth: 1, borderBottomColor: "#E2E8F0" },
  linkableText: { fontSize: 13 },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 4 },
});
