import React, { useCallback, useEffect, useState } from "react";
import { View, Text, FlatList, StyleSheet, RefreshControl, Pressable, Alert, TextInput, ScrollView } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Loading } from "@/components/common/Loading";
import { ErrorState } from "@/components/common/ErrorState";
import { Empty } from "@/components/common/Empty";
import { SearchField } from "@/components/common/SearchField";
import { Button } from "@/components/common/Button";
import { AppModal } from "@/components/common/Modal";
import { useTheme } from "@/theme/useTheme";
import { getSuppliers, createSupplier, updateSupplier, deleteSupplier, getSupplierPurchases, getSupplierPayments, getSupplier } from "@/services/management.service";
import { getRequests } from "@/services/management.service";
import { formatCurrency } from "@/utils/currency";
import { formatDateTime } from "@/utils/date";
import { useLanguage } from "@/i18n";

export default function SuppliersManagement() {
  const { theme } = useTheme();
  const { t, lang, isRTL: rtl } = useLanguage();
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [filtered, setFiltered] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", address: "" });
  const [submitting, setSubmitting] = useState(false);
  const [selected, setSelected] = useState<any | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ phone: "", address: "" });
  const [purchases, setPurchases] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await getSuppliers();
      setSuppliers(data);
      setFiltered(data);
    } catch {
      setError("suppliersPage.couldNotLoad");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!search.trim()) setFiltered(suppliers);
    else {
      const s = search.toLowerCase();
      setFiltered(suppliers.filter((c) => c.name?.toLowerCase().includes(s) || c.phone?.includes(s)));
    }
  }, [search, suppliers]);

  const openDetail = async (s: any) => {
    setSelected(s);
    setDetail(s);
    setEditForm({ phone: s.phone || "", address: s.address || "" });
    try {
      const [purs, pays, reqRes] = await Promise.all([getSupplierPurchases(s.id).catch(() => []), getSupplierPayments(s.id).catch(() => []), getRequests({ source: "supplier", search: s.name }).then((r) => r.requests || []).catch(() => [])]);
      setPurchases(purs);
      setPayments(pays);
      setRequests(reqRes);
    } catch {}
  };

  const handleCreate = async () => {
    if (!form.name.trim() || !form.phone.trim()) {
      Alert.alert(t("suppliersPage.invalid", "Invalid"), t("suppliersPage.requiredFields", "Name and phone are required"));
      return;
    }
    setSubmitting(true);
    try {
      await createSupplier({ name: form.name.trim(), phone: form.phone.trim(), address: form.address.trim() || undefined });
      setShowCreate(false);
      setForm({ name: "", phone: "", address: "" });
      load();
      Alert.alert(t("suppliersPage.success", "Success"), t("suppliersPage.created", "Supplier created"));
    } catch {
      Alert.alert(t("suppliersPage.failed", "Failed"), t("suppliersPage.createFailed", "Create failed"));
    } finally {
      setSubmitting(false);
    }
  };
  const handleEdit = async () => {
    if (!detail) return;
    try {
      await updateSupplier(detail.id, { phone: editForm.phone.trim() || undefined, address: editForm.address.trim() || undefined });
      Alert.alert(t("suppliersPage.success", "Success"), t("suppliersPage.updated", "Supplier updated"));
      load();
      const updated = await getSuppliers().then((ws) => ws.find((x: any) => x.id === detail.id));
      if (updated) setDetail(updated);
    } catch {
      Alert.alert(t("suppliersPage.failed", "Failed"), t("suppliersPage.editFailed", "Edit failed"));
    }
  };
  const handleDelete = async () => {
    if (!detail) return;
    Alert.alert(t("suppliersPage.deleteTitle", "Delete supplier"), t("suppliersPage.deleteConfirm", "Delete {name}? Requires balance 0 and no purchases or payments.").replace("{name}", detail.name), [
      { text: t("suppliersPage.cancel", "Cancel"), style: "cancel" },
      {
        text: t("suppliersPage.deleteButton", "Delete"),
        style: "destructive",
        onPress: async () => {
          try {
            await deleteSupplier(detail.id);
            Alert.alert(t("suppliersPage.deleted", "Supplier deleted"));
            setSelected(null);
            load();
          } catch {
            Alert.alert(t("suppliersPage.failed", "Failed"), t("suppliersPage.deleteFailed", "Delete failed"));
          }
        },
      },
    ]);
  };

  if (loading) return <Loading message={t("suppliersPage.loading", "Loading suppliers...")} />;
  if (error && suppliers.length === 0) return <ErrorState title={t("suppliersPage.couldNotLoad", "Could not load suppliers")} message={t(error)} onRetry={load} />;

  return (
    <Screen padded={false}>
      <View style={{ padding: 16, backgroundColor: theme.colors.background }}>
        <Text style={[styles.title, { color: theme.colors.text }, rtl && { textAlign: "right" }]}>{t("suppliersPage.title", "Suppliers")}</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }, rtl && { textAlign: "right" }]}>{t("suppliersPage.subtitle", "{count} suppliers • purchases & payments").replace("{count}", String(suppliers.length))}</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
          <View style={{ flex: 1 }}>
            <SearchField value={search} onChangeText={setSearch} placeholder={t("suppliersPage.search", "Search name or phone")} />
          </View>
          <Button title={t("suppliersPage.newButton", "+ New")} onPress={() => setShowCreate(true)} testID="supplier-create-open" />
        </View>
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: 16, paddingTop: 0 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
        ListEmptyComponent={<Empty title={t("suppliersPage.noSuppliers", "No suppliers")} message={search ? t("suppliersPage.noMatchingSuppliers", "No matching suppliers") : t("suppliersPage.noSuppliersYet", "No suppliers yet")} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => openDetail(item)} style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }, theme.shadows.xs]}>
            <Text style={[styles.name, { color: theme.colors.text }]}>{item.name}</Text>
            <Text style={[styles.sub, { color: theme.colors.textSecondary }]}>{item.phone} {item.address ? `• ${item.address}` : ""}</Text>
            <Text style={[styles.balance, { color: theme.colors.primary }]}>{formatCurrency(item.balance, "DA")} {t("suppliersPage.balance", "balance")}</Text>
          </Pressable>
        )}
      />
      <AppModal visible={showCreate} onClose={() => setShowCreate(false)} title={t("suppliersPage.newTitle", "New supplier")}>
        <View style={{ gap: 12 }}>
          <TextInput placeholder={t("suppliersPage.nameRequired", "Name *")} value={form.name} onChangeText={(v) => setForm({ ...form, name: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} testID="supplier-name-input" />
          <TextInput placeholder={t("suppliersPage.phoneRequired", "Phone *")} value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} />
          <TextInput placeholder={t("suppliersPage.address", "Address")} value={form.address} onChangeText={(v) => setForm({ ...form, address: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text }]} placeholderTextColor={theme.colors.textTertiary} />
          <Button title={submitting ? t("suppliersPage.creating", "Creating...") : t("suppliersPage.createButton", "Create supplier")} onPress={handleCreate} loading={submitting} testID="supplier-create-submit" />
          <Button title={t("suppliersPage.cancel", "Cancel")} variant="secondary" onPress={() => setShowCreate(false)} />
        </View>
      </AppModal>
      <AppModal visible={!!selected} onClose={() => setSelected(null)} title={detail ? detail.name : t("suppliersPage.detailTitle", "Supplier detail")}>
        {detail ? (
          <ScrollView contentContainerStyle={{ gap: 12 }}>
            <Text style={[styles.name, { color: theme.colors.text }]}>{detail.name}</Text>
            <Text style={[styles.sub, { color: theme.colors.textSecondary }]}>{detail.phone}</Text>
            <Text style={[styles.balance, { color: theme.colors.primary }]}>{formatCurrency(detail.balance, "DA")} {t("suppliersPage.balance", "balance")}</Text>
            <View style={[styles.section, { borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceHover }]}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{t("suppliersPage.editTitle", "Edit supplier")}</Text>
              <TextInput placeholder={t("suppliersPage.phone", "Phone")} value={editForm.phone} onChangeText={(v) => setEditForm({ ...editForm, phone: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text, marginTop: 8 }]} placeholderTextColor={theme.colors.textTertiary} testID="supplier-edit-phone" />
              <TextInput placeholder={t("suppliersPage.address", "Address")} value={editForm.address} onChangeText={(v) => setEditForm({ ...editForm, address: v })} style={[styles.input, { borderColor: theme.colors.border, color: theme.colors.text, marginTop: 8 }]} placeholderTextColor={theme.colors.textTertiary} />
              <View style={{ marginTop: 8 }}>
                <Button title={t("suppliersPage.saveEdit", "Save edit")} onPress={handleEdit} testID="supplier-edit-save" />
              </View>
              <View style={{ marginTop: 8 }}>
                <Button title={t("suppliersPage.deleteSupplier", "Delete supplier")} variant="secondary" onPress={handleDelete} testID="supplier-delete" />
              </View>
            </View>
            <View style={[styles.section, { borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceHover }]}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{t("suppliersPage.purchases", "Purchases")} ({purchases.length})</Text>
              {purchases.length === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 12 }}>{t("suppliersPage.noPurchases", "No purchases")}</Text> : purchases.slice(0, 5).map((p: any) => <Text key={p.id} style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 }}>{formatDateTime(p.date, lang)} • {formatCurrency(p.total, "DA")} • {p.items?.length || 0} {t("suppliersPage.items", "items")}</Text>)}
            </View>
            <View style={[styles.section, { borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceHover }]}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{t("suppliersPage.payments", "Payments")} ({payments.length})</Text>
              {payments.length === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 12 }}>{t("suppliersPage.noPayments", "No payments")}</Text> : payments.slice(0, 5).map((p: any) => <Text key={p.id} style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 }}>{formatCurrency(p.amount, "DA")} • {p.note || ""}</Text>)}
            </View>
            <View style={[styles.section, { borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceHover }]}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>{t("suppliersPage.requests", "Requests")} ({requests.length})</Text>
              {requests.length === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 12 }}>{t("suppliersPage.noRequests", "No requests")}</Text> : requests.slice(0, 5).map((r: any) => <Text key={r.id} style={{ color: theme.colors.textSecondary, fontSize: 12, marginTop: 4 }}>{r.type} • {t(`common.statuses.${String(r.status || "").toLowerCase()}`, String(r.status || "").replace(/_/g, " "))} • {r.total ? formatCurrency(r.total, "DA") : ""}</Text>)}
            </View>
            <Button title={t("suppliersPage.close", "Close")} variant="secondary" onPress={() => setSelected(null)} />
          </ScrollView>
        ) : null}
      </AppModal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 18, fontWeight: "800" },
  subtitle: { fontSize: 12, marginTop: 4 },
  card: { borderRadius: 12, padding: 12, borderWidth: 1, marginBottom: 10 },
  name: { fontWeight: "700", fontSize: 15 },
  sub: { fontSize: 12, marginTop: 2 },
  balance: { fontWeight: "700", fontSize: 13, marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 13 },
  section: { borderRadius: 10, padding: 10, borderWidth: 1, marginTop: 8 },
  sectionTitle: { fontSize: 13, fontWeight: "700", marginBottom: 6 },
});
