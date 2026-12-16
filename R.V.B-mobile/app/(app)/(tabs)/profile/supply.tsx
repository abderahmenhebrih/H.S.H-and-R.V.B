import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, Alert, TextInput } from "react-native";
import { Screen } from "@/components/common/Screen";
import { Button } from "@/components/common/Button";
import { Loading } from "@/components/common/Loading";
import { getCatalogForSupplier, createNewSupply, getConfig } from "@/services/supplier.service";
import type { CatalogProduct } from "@/types/supplier";
import { formatCurrency } from "@/utils/currency";
import { useRouter } from "expo-router";
import { useLanguage } from "@/i18n";

type Item = { productId: string; quantity: string; weightKg: string; price: string };

function roundMoney(v:number){ return Math.round(v*100)/100; }

export default function NewSupplyScreen(){
  const router = useRouter();
  const { t, isRTL: rtl } = useLanguage();
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [items, setItems] = useState<Item[]>([{ productId: "", quantity: "1", weightKg: "0", price: "0" }]);
  const [currency, setCurrency] = useState("DA");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string|null>(null);
  const [showPickerFor, setShowPickerFor] = useState<number|null>(null);

  useEffect(()=>{
    (async()=>{
      try{
        const [cat, cfg] = await Promise.all([getCatalogForSupplier(), getConfig().catch(()=>({currency:"DA"} as any))]);
        setProducts(cat.products);
        setCurrency(cfg.currency || "DA");
      }catch{
        setError("selfServiceForms.catalogFailed");
      }finally{ setLoading(false); }
    })();
  },[]);

  const updateItem = (idx:number, field: keyof Item, value:string)=>{
    setItems(prev=> prev.map((it,i)=> i===idx ? {...it, [field]:value} : it));
  };
  const addItem = ()=>{
    if(items.length>=50){ Alert.alert(t("selfServiceForms.limit", "Limit"), t("selfServiceForms.maxItems", "Maximum 50 items")); return; }
    setItems(prev=> [...prev, { productId:"", quantity:"1", weightKg:"0", price:"0" }]);
  };
  const removeItem = (idx:number)=>{
    if(items.length===1){ Alert.alert(t("selfServiceForms.required", "Required"), t("selfServiceForms.oneItemRequired", "At least one item is required")); return; }
    setItems(prev=> prev.filter((_,i)=> i!==idx));
  };

  const validate = ():string|null=>{
    if(items.length===0) return t("selfServiceForms.oneItemRequired", "At least one item is required");
    if(items.length>50) return t("selfServiceForms.tooManyItems", "Too many items (maximum 50)");
    for(let i=0;i<items.length;i++){
      const it = items[i];
      if(!it.productId) return t("selfServiceForms.itemProductRequired", "Item {item}: product is required").replace("{item}", String(i+1));
      const q = Number(it.quantity);
      if(!Number.isFinite(q) || q<=0) return t("selfServiceForms.itemQuantityInvalid", "Item {item}: quantity must be greater than 0").replace("{item}", String(i+1));
      const w = Number(it.weightKg);
      if(!Number.isFinite(w) || w<0) return t("selfServiceForms.itemWeightInvalid", "Item {item}: weight must be at least 0").replace("{item}", String(i+1));
      const p = Number(it.price);
      if(!Number.isFinite(p) || p<0) return t("selfServiceForms.itemPriceInvalid", "Item {item}: price must be at least 0").replace("{item}", String(i+1));
      if(!products.find(pr=> pr.id===it.productId)) return t("selfServiceForms.itemProductNotFound", "Item {item}: product not found").replace("{item}", String(i+1));
    }
    return null;
  };

  const handleSubmit = async()=>{
    const v = validate();
    if(v){ setError(v); return; }
    if(submitting) return;
    setError(null);
    setSubmitting(true);
    try{
      const payloadItems = items.map(it=> ({
        productId: it.productId,
        quantity: Number(it.quantity),
        weightKg: Number(it.weightKg),
        price: Number(it.price),
        // total will be ignored, server recomputes
      }));
      // Intentionally try to forge total to test server authority (but UI won't send forged total unless we add)
      // For normal flow, we don't send total
      await createNewSupply({ items: payloadItems });
      Alert.alert(t("selfServiceForms.success", "Success"), t("selfServiceForms.supplySubmitted", "New supply submitted for review."), [{text:t("selfServiceForms.ok", "OK"), onPress:()=> router.back()}]);
      setItems([{ productId:"", quantity:"1", weightKg:"0", price:"0" }]);
    }catch(e:any){
      const code = e?.code;
      if(code==="RVB_PRODUCT_NOT_FOUND") setError(t("selfServiceForms.productNotFound", "Product not found"));
      else if(code==="RVB_ITEMS_REQUIRED") setError(t("selfServiceForms.itemsRequired", "Items are required"));
      else if(code==="RVB_ITEMS_TOO_MANY") setError(t("selfServiceForms.tooManyItems", "Too many items (maximum 50)"));
      else if(code==="RVB_QUANTITY_INVALID") setError(t("selfServiceForms.quantityInvalid", "Quantity must be greater than 0"));
      else if(code==="RVB_WEIGHT_INVALID") setError(t("selfServiceForms.weightInvalid", "Weight must be at least 0"));
      else if(code==="RVB_PRICE_INVALID") setError(t("selfServiceForms.priceInvalid", "Price must be at least 0"));
      else setError(t("selfServiceForms.supplyFailed", "Failed to submit supply"));
    }finally{
      setSubmitting(false);
    }
  };

  if(loading) return <Loading message={t("selfServiceForms.catalogLoading", "Loading catalog...")} />;
  if(error && products.length===0) {
    return (
      <Screen padded>
        <Text style={styles.error}>{error.startsWith("selfServiceForms.") ? t(error) : error}</Text>
        <Button title={t("common.retry", "Retry")} onPress={()=>{ setLoading(true); setError(null); getCatalogForSupplier().then(r=> setProducts(r.products)).catch(()=> setError("selfServiceForms.catalogFailed")).finally(()=> setLoading(false)); }} />
      </Screen>
    );
  }

  return (
    <Screen padded scroll>
      <Text style={[styles.title, rtl && {textAlign:"right"}]}>{t("selfServiceForms.supplyTitle", "New supply")}</Text>
      <Text style={[styles.subtitle, rtl && {textAlign:"right"}]}>{t("selfServiceForms.supplySubtitle", "The supply is under review. A purchase is created only after management accepts it.")}</Text>
      <Text style={[styles.hint, rtl && {textAlign:"right"}]}>{t("selfServiceForms.supplyTotalHint", "The server computes total as weight × price, rounded. Client totals are ignored.")}</Text>

      {items.map((it, idx)=> {
        const w = Number(it.weightKg) || 0;
        const p = Number(it.price) || 0;
        const est = roundMoney(w * p);
        const prodName = products.find(pr=> pr.id===it.productId)?.name || t("selfServiceForms.selectProduct", "Select product");
        return (
          <View key={idx} style={styles.itemCard}>
            <View style={styles.itemHeader}>
              <Text style={styles.itemTitle}>{t("selfServiceForms.item", "Item")} {idx+1}</Text>
              {items.length>1 ? <Pressable onPress={()=> removeItem(idx)}><Text style={styles.remove}>{t("selfServiceForms.remove", "Remove")}</Text></Pressable> : null}
            </View>
            <Pressable style={styles.picker} onPress={()=> setShowPickerFor(showPickerFor===idx? null : idx)}>
              <Text style={styles.pickerText}>{prodName}</Text>
              <Text style={styles.pickerHint}>{t("selfServiceForms.tapToChoose", "Tap to choose")}</Text>
            </Pressable>
            {showPickerFor===idx ? (
              <View style={styles.pickerList}>
                <ScrollView style={{maxHeight:150}}>
                  {products.map(pr=>(
                    <Pressable key={pr.id} style={styles.productRow} onPress={()=> { updateItem(idx,"productId",pr.id); setShowPickerFor(null); }}>
                      <Text style={styles.productName}>{pr.name}</Text>
                      <Text style={styles.productPrice}>{formatCurrency(pr.price,currency)} {pr.available? `• ${t("selfServiceForms.available", "available")}`:""}</Text>
                    </Pressable>
                  ))}
                  {products.length===0 ? <Text style={styles.hint}>{t("common.noProducts", "No products available")}</Text> : null}
                </ScrollView>
              </View>
            ) : null}
            <View style={styles.row}>
              <View style={styles.field}>
                <Text style={styles.label}>{t("selfServiceForms.quantityLabel", "Quantity *")}</Text>
                <TextInput style={styles.input} value={it.quantity} onChangeText={v=> updateItem(idx,"quantity",v)} keyboardType="numeric" placeholder="1" />
              </View>
              <View style={styles.field}>
                <Text style={styles.label}>{t("selfServiceForms.weightLabel", "Weight (kg)")}</Text>
                <TextInput style={styles.input} value={it.weightKg} onChangeText={v=> updateItem(idx,"weightKg",v)} keyboardType="numeric" placeholder="0" />
              </View>
            </View>
            <View style={styles.row}>
              <View style={styles.field}>
                <Text style={styles.label}>{t("selfServiceForms.priceLabel", "Price ({currency}/kg)").replace("{currency}", currency)}</Text>
                <TextInput style={styles.input} value={it.price} onChangeText={v=> updateItem(idx,"price",v)} keyboardType="numeric" placeholder="0" />
              </View>
              <View style={styles.field}>
                <Text style={styles.label}>{t("selfServiceForms.estimatedTotal", "Estimated total")}</Text>
                <View style={styles.totalBox}><Text style={styles.totalText}>{formatCurrency(est,currency)}</Text></View>
                <Text style={styles.calcHint}>{t("selfServiceForms.weightTimesPrice", "weight × price")}</Text>
              </View>
            </View>
          </View>
        );
      })}

      <Pressable onPress={addItem} style={styles.addBtn}><Text style={styles.addText}>{t("selfServiceForms.addProduct", "+ Add product")}</Text></Pressable>
      <Text style={styles.hint}>{t("selfServiceForms.maxItemsHint", "Maximum 50 items; at least one is required.")} {t("selfServiceForms.duplicatesAllowed", "Duplicate products are allowed.")}</Text>
      {error ? <Text style={styles.error}>{error.startsWith("selfServiceForms.") ? t(error) : error}</Text> : null}
      <Button title={t("selfServiceForms.supplySubmitted", "Submit new supply")} onPress={handleSubmit} loading={submitting} disabled={submitting} />
      <Text style={styles.hint}>{t("selfServiceForms.supplyReviewHint", "The supply is under review. Inventory and balance do not change until acceptance. Server total is authoritative.")}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title:{fontSize:20,fontWeight:"800",color:"#0F172A"},
  subtitle:{marginTop:6,color:"#64748B",fontSize:13},
  hint:{marginTop:6,color:"#94A3B8",fontSize:11,textAlign:"center"},
  error:{color:"#DC2626",textAlign:"center",marginVertical:8,fontSize:13},
  itemCard:{marginTop:12,backgroundColor:"#fff",borderRadius:12,padding:12,borderWidth:1,borderColor:"#E2E8F0"},
  itemHeader:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:8},
  itemTitle:{fontWeight:"700",color:"#0F172A"},
  remove:{color:"#DC2626",fontWeight:"600",fontSize:12},
  picker:{borderWidth:1,borderColor:"#CBD5E1",borderRadius:8,padding:10,backgroundColor:"#F8FAFC"},
  pickerText:{fontWeight:"600",color:"#0F172A"},
  pickerHint:{color:"#94A3B8",fontSize:11,marginTop:2},
  pickerList:{marginTop:8,borderWidth:1,borderColor:"#E2E8F0",borderRadius:8,backgroundColor:"#fff",maxHeight:150},
  productRow:{padding:10,borderBottomWidth:1,borderBottomColor:"#F1F5F9"},
  productName:{fontWeight:"600",color:"#0F172A"},
  productPrice:{color:"#64748B",fontSize:11,marginTop:2},
  row:{flexDirection:"row",gap:10,marginTop:10},
  field:{flex:1},
  label:{fontSize:11,color:"#64748B",fontWeight:"600",textTransform:"uppercase",marginBottom:4},
  input:{borderWidth:1,borderColor:"#CBD5E1",borderRadius:8,padding:10,fontSize:14,color:"#0F172A",backgroundColor:"#fff"},
  totalBox:{borderWidth:1,borderColor:"#E2E8F0",borderRadius:8,padding:10,backgroundColor:"#F1F5F9",alignItems:"center"},
  totalText:{fontWeight:"800",color:"#0F766E"},
  calcHint:{color:"#94A3B8",fontSize:10,marginTop:2,textAlign:"center"},
  addBtn:{marginTop:12,alignItems:"center",padding:10,borderWidth:1,borderColor:"#0F766E",borderRadius:8,backgroundColor:"#fff"},
  addText:{color:"#0F766E",fontWeight:"600"},
});
