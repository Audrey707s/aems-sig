"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[AEMS_PAGE_ERROR]", { message: error.message, digest: error.digest });
  }, [error]);

  return (
    <main role="alert" className="mx-auto flex min-h-[55vh] max-w-2xl flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="rounded-full bg-red-50 px-4 py-2 text-sm font-semibold text-red-700">Halaman mengalami kendala</div>
      <h1 className="text-xl font-bold text-[#1A3263]">Data belum dapat ditampilkan</h1>
      <p className="max-w-lg text-sm leading-6 text-[#547792]">Terjadi gangguan saat memuat halaman ini. Coba muat ulang bagian ini; halaman lain tetap dapat dibuka.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" onClick={() => reset()} className="rounded-lg bg-[#1A3263] px-4 py-2.5 text-sm font-semibold text-white">Coba muat ulang</button>
        <Link href="/dashboard" className="rounded-lg border border-[#E8E2DB] bg-white px-4 py-2.5 text-sm font-semibold text-[#1A3263]">Kembali ke Dashboard</Link>
      </div>
    </main>
  );
}
