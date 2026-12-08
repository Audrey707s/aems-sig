"use client";

import { formatNumber } from "@/lib/utils/format-number";
import React, { useEffect, useState, useCallback } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Trash2, GitBranch, AlertTriangle, Edit3 } from "lucide-react";
import { HierarchyTree } from "@/components/hierarchy/HierarchyTree";
import { HierarchyNode } from "@/lib/types/domain";
import { MasterEditForm } from "@/components/master/MasterEditForm";
import { useAuth } from "@/components/ui/AppShell";

export default function AssetDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { can, user } = useAuth();
  const searchParams = useSearchParams();
  const [success, setSuccess] = useState("");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [detail, setDetail] = useState<any>(null);
  const [tree, setTree] = useState<HierarchyNode | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showConvertModal, setShowConvertModal] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertForm, setConvertForm] = useState({
    equipment_no: "",
    kind: "OTHER",
    parent_asset_no: "",
    parent_sub_no: "0000",
    reason: "Koreksi klasifikasi master data: aset sebenarnya merupakan equipment.",
  });
  const [editing, setEditing] = useState(searchParams.get("edit") === "1");

  const loadData = useCallback(async () => {
    setLoading(true);
    setDetail(null);
    setErrorMsg(null);
    try {
      const resAsset = await fetch(`/api/v1/assets/${params.id}`, { cache: "no-store" });
      const jsonAsset = await resAsset.json();
      if (!resAsset.ok) throw new Error(jsonAsset.error?.message || "Detail aset gagal dimuat.");
      if (jsonAsset.data) setDetail(jsonAsset.data);
      if (jsonAsset.tree) setTree(jsonAsset.tree);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Periksa koneksi dan coba kembali.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const res = await fetch(`/api/v1/assets/${params.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: deleteReason }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErrorMsg(json.error?.message || "Gagal menghapus aset.");
      return;
    }
    router.push("/assets");
  };

  const handleConvert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (converting) return;
    setConverting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/v1/assets/${params.id}/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(convertForm),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || "Konversi aset menjadi equipment gagal.");
      router.push(`/equipment/${json.data.equipment_id}`);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Konversi gagal. Periksa koneksi dan coba kembali.");
      setConverting(false);
    }
  };

  if (!loading && !detail) return <div role="alert" className="space-y-4 rounded-xl border bg-white p-6">
    <h1 className="text-xl font-bold">Detail tidak tersedia</h1>
    <p>{errorMsg || "Data tidak ditemukan."}</p>
    <button type="button" onClick={() => void loadData()} className="rounded-lg border px-4 py-2">Coba kembali</button>
    <Link href="/assets" className="ml-3 underline">Kembali ke daftar</Link>
  </div>;

  if (loading || !detail) {
    return <div className="text-sm text-[#547792]">Memuat detail aset...</div>;
  }

  const { asset, category_name, location_name, direct_equipment, history, audit_logs } = detail;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/assets"
            className="p-2 rounded-lg border border-[#E8E2DB] bg-white hover:bg-[#F6F4F0] text-[#1A3263]"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="aems-badge font-mono text-xs font-bold px-2.5 py-0.5 rounded bg-[#1A3263] text-[#FAB95B]">
                {asset.sap_asset_no} (Sub-aset SAP {asset.sap_sub_no})
              </span>
              <span className="aems-badge text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">
                {asset.status}
              </span>
            </div>
            <h1 className="text-xl font-bold mt-1 text-[#1A3263]">{asset.name}</h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/mapping?assetId=${asset.id}`}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#547792]/40 bg-white text-xs font-bold text-[#1A3263] hover:bg-[#F6F4F0]"
          >
            <GitBranch className="w-3.5 h-3.5 text-[#547792]" />
            <span>Ajukan Mapping</span>
          </Link>
          {can("asset:write") && can("equipment:write") && (
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setConvertForm({
                  equipment_no: "",
                  kind: "OTHER",
                  parent_asset_no: "",
                  parent_sub_no: "0000",
                  reason: "Koreksi klasifikasi master data: aset sebenarnya merupakan equipment.",
                });
                setShowConvertModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#547792]/40 bg-white text-xs font-bold text-[#1A3263]"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Konversi ke Equipment</span>
            </button>
          )}
          {can("asset:write") && (
            <>
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A3263] text-white text-xs font-bold"
              >
                <Edit3 className="w-3.5 h-3.5 text-[#FAB95B]" />
                <span>Ubah Aset</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setShowDeleteModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-50 text-red-700 border border-red-200 text-xs font-bold hover:bg-red-100"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Hapus</span>
              </button>
            </>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {success && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{success}</p>}
      {editing && can("asset:write") && <MasterEditForm kind="asset" item={asset} references={detail.references} isAdmin={user?.role === "ADMIN"} onCancel={()=>setEditing(false)} onReload={async()=>{setEditing(false);await loadData();}} onSaved={async()=>{setEditing(false);await loadData();setSuccess("Perubahan aset berhasil disimpan.");}}/>}

      {/* Asset Metadata Card & Tree */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="p-5 rounded-xl bg-white border border-[#E8E2DB] space-y-3 text-xs shadow-sm">
          <h2 className="text-sm font-bold text-[#1A3263] border-b border-[#E8E2DB] pb-2">
            Informasi Induk Aset SAP
          </h2>
          <div className="grid grid-cols-2 gap-y-2.5">
            <span className="text-[#547792]">Kondisi fisik:</span>
            <span>{String(asset.attributes?.physical_condition || "TIDAK_DIKETAHUI").replaceAll("_", " ")}</span>
            <span className="text-[#547792]">Deskripsi:</span>
            <span>{asset.description || "-"}</span>
            <span className="text-[#547792]">Company Code:</span>
            <span className="font-mono font-bold text-[#1A3263]">{asset.company_code}</span>
            <span className="text-[#547792]">Business Key:</span>
            <span className="font-mono font-bold text-[#1A3263]">{asset.asset_key_norm}</span>
            <span className="text-[#547792]">Kategori:</span>
            <span className="font-semibold text-[#1A3263]">{category_name}</span>
            <span className="text-[#547792]">Lokasi:</span>
            <span className="font-semibold text-[#1A3263]">{location_name}</span>
            <span className="text-[#547792]">Cost Center:</span>
            <span className="font-mono text-[#1A3263]">{asset.cost_center || "-"}</span>
            <span className="text-[#547792]">Tanggal Perolehan:</span>
            <span className="text-[#1A3263]">{asset.acquisition_date || "-"}</span>
            <span className="text-[#547792]">Tanggal Kapitalisasi:</span>
            <span className="text-[#1A3263]">{String(asset.attributes?.capitalized_on || "-")}</span>
            <span className="text-[#547792]">Lifetime (Masa Umur):</span>
            <span className="text-[#1A3263]">{asset.attributes?.useful_life !== undefined && asset.attributes?.useful_life !== null ? String(asset.attributes.useful_life) : "-"}</span>
            <span className="text-[#547792]">Nilai Perolehan:</span>
            <span className="font-mono font-bold text-[#1A3263]">
              {asset.acquisition_value !== null
                ? `${asset.currency || "IDR"} ${Number(asset.acquisition_value).toLocaleString("id-ID")}`
                : "Terbatas"}
            </span>
            <span className="text-[#547792]">Pabrikan / Model:</span>
            <span className="text-[#1A3263]">
              {asset.manufacturer || "-"} / {asset.model || "-"}
            </span>
            <span className="text-[#547792]">Nomor Seri:</span>
            <span className="font-mono text-[#1A3263]">{asset.serial_no || "-"}</span>
          </div>
        </div>

        <div className="lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#1A3263]">
              Struktur Hierarki Aset &amp; Equipment ({formatNumber(direct_equipment.length)} Level-1)
            </h2>
          </div>
          {tree ? (
            <HierarchyTree root={tree} highlightId={asset.id} />
          ) : (
            <div className="p-6 rounded-xl bg-white border border-[#E8E2DB] text-xs text-[#547792]">
              Belum ada struktur hierarki untuk aset ini.
            </div>
          )}
        </div>
      </div>

      {/* History & Audit Log */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-xl bg-white border border-[#E8E2DB] shadow-sm">
          <h2 className="text-sm font-bold text-[#1A3263] mb-3">Riwayat Mapping pada Aset Ini</h2>
          {history.length === 0 ? (
            <p className="text-xs text-[#547792]">Belum ada histori perubahan mapping.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
              {history.map((h: any) => (
                <div
                  key={h.id}
                  className="p-3 rounded-lg bg-[#F6F4F0] border border-[#E8E2DB] flex justify-between"
                >
                  <div>
                    <div className="font-bold text-[#1A3263]">
                      {h.event_type} — {h.equipment_no} ({h.equipment_name})
                    </div>
                    <div className="text-[#547792] mt-0.5">Alasan: {h.reason}</div>
                  </div>
                  <div className="text-right text-[11px] text-[#547792]">
                    {new Date(h.occurred_at).toLocaleDateString("id-ID")}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-5 rounded-xl bg-white border border-[#E8E2DB] shadow-sm">
          <h2 className="text-sm font-bold text-[#1A3263] mb-3">Log Audit Entitas</h2>
          <div className="space-y-2 text-xs">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {audit_logs.map((log: any) => (
              <div
                key={log.id}
                className="p-3 rounded-lg bg-[#F6F4F0] border border-[#E8E2DB] flex justify-between"
              >
                <div>
                  <span className="font-bold text-[#1A3263]">{log.action}</span> oleh{" "}
                  <span className="font-medium text-[#547792]">{log.actor_name}</span>
                </div>
                <span className="text-[11px] text-[#547792]">
                  {new Date(log.occurred_at).toLocaleString("id-ID")}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {showConvertModal && (
        <div className="fixed inset-0 z-50 bg-[#1A3263]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleConvert} className="bg-white rounded-2xl max-w-xl w-full max-h-[calc(100dvh-2rem)] overflow-y-auto p-6 shadow-xl border border-[#E8E2DB] space-y-4 text-xs">
            <div className="border-b border-[#E8E2DB] pb-3">
              <h2 className="text-base font-bold text-[#1A3263]">Konversi Aset menjadi Equipment</h2>
              <p className="mt-1 text-[#547792]">Data sumber: {asset.sap_asset_no}/{asset.sap_sub_no} · {asset.name}</p>
            </div>
            <div>
              <label className="block font-semibold text-[#1A3263] mb-1">Nomor Equipment *</label>
              <input required value={convertForm.equipment_no} onChange={e => setConvertForm(v => ({...v,equipment_no:e.target.value}))} className="w-full rounded-lg border border-[#E8E2DB] px-3 py-2" placeholder="Masukkan nomor equipment resmi" />
            </div>
            <div>
              <label className="block font-semibold text-[#1A3263] mb-1">Jenis Equipment *</label>
              <select value={convertForm.kind} onChange={e => setConvertForm(v => ({...v,kind:e.target.value}))} className="w-full rounded-lg border border-[#E8E2DB] px-3 py-2 bg-white">
                <option value="WHOLE_UNIT">Perangkat Utuh</option>
                <option value="COMPONENT">Komponen</option>
                <option value="OTHER">Lainnya</option>
              </select>
            </div>
            <div className="rounded-lg border border-[#E8E2DB] bg-[#F6F4F0] p-3 space-y-2">
              <p className="font-bold text-[#1A3263]">Penempatan Equipment</p>
              <p className="text-[#547792]">Kosongkan nomor aset induk untuk membuat equipment mandiri. Isi nomor SAP induk jika equipment merupakan bagian dari aset lain.</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="font-semibold text-[#1A3263]">No. Aset SAP Induk (opsional)
                  <input value={convertForm.parent_asset_no} onChange={e => setConvertForm(v => ({...v,parent_asset_no:e.target.value}))} className="mt-1 w-full rounded-lg border border-[#E8E2DB] px-3 py-2" placeholder="Contoh: 190000012345" />
                </label>
                <label className="font-semibold text-[#1A3263]">Sub-aset SAP
                  <input value={convertForm.parent_sub_no} onChange={e => setConvertForm(v => ({...v,parent_sub_no:e.target.value}))} className="mt-1 w-full rounded-lg border border-[#E8E2DB] px-3 py-2" placeholder="0000" />
                </label>
              </div>
              <p className="text-[11px] text-[#547792]">Aset induk harus berbeda dari aset sumber dan masih aktif.</p>
            </div>
            <div>
              <label className="block font-semibold text-[#1A3263] mb-1">Alasan Konversi *</label>
              <textarea required minLength={3} rows={2} value={convertForm.reason} onChange={e => setConvertForm(v => ({...v,reason:e.target.value}))} className="w-full rounded-lg border border-[#E8E2DB] px-3 py-2" />
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              Konversi akan menonaktifkan record Aset SAP sumber, membuat record Equipment baru, memindahkan spesifikasi ke Equipment, dan menyimpan referensi data asal untuk audit. Konversi ditolak bila aset sumber masih memiliki equipment aktif.
            </div>
            <div className="flex justify-end gap-2 border-t border-[#E8E2DB] pt-3">
              <button type="button" disabled={converting} onClick={() => setShowConvertModal(false)} className="rounded-lg border border-[#E8E2DB] px-4 py-2 font-semibold text-[#547792]">Batal</button>
              <button type="submit" disabled={converting} className="rounded-lg bg-[#1A3263] px-4 py-2 font-bold text-white disabled:opacity-50">{converting ? "Memproses..." : "Konversi Sekarang"}</button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Modal */}
      {showDeleteModal && (
        <div className="fixed inset-0 z-50 bg-[#1A3263]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleDelete}
            className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-[#E8E2DB] space-y-4 text-xs"
          >
            <h2 className="text-base font-bold text-red-700">
              Konfirmasi Penghapusan Aset
            </h2>
            <p className="text-[#547792]">
              Aset yang masih memiliki equipment aktif terhubung tidak dapat dihapus sebelum seluruh relasi equipment dilepas terlebih dahulu.
            </p>
            <div>
              <label className="block font-semibold text-[#1A3263] mb-1">Alasan Penghapusan *</label>
              <textarea
                required
                rows={2}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Contoh: Aset telah di-write-off..."
                className="w-full px-3 py-2 rounded-lg border border-[#E8E2DB] text-[#1A3263]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteModal(false)}
                className="px-4 py-2 rounded-lg border border-[#E8E2DB] text-[#547792] font-semibold"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-red-600 text-white font-bold"
              >
                Hapus Aset
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
