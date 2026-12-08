/** Format numeric quantities using Indonesian thousands separators (e.g. 16.613). */
export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "0";
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(value);
}
