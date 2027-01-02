export function majorToMinor(raw: string | undefined): string | null {
  const value = String(raw ?? "").trim().replaceAll(",", "");
  if (!value) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  try {
    return (BigInt(whole) * BigInt(100) + BigInt((fraction || "0").padEnd(2, "0"))).toString();
  } catch {
    return null;
  }
}

export function minorToMajor(raw: string): string {
  if (!/^\d{1,14}$/.test(raw)) return "";
  const minor = BigInt(raw);
  const whole = minor / BigInt(100);
  const cents = (minor % BigInt(100)).toString().padStart(2, "0");
  return `${whole.toString()}.${cents}`;
}

export function formatMinorAmount(currency: string, minor: string): string {
  const major = minorToMajor(minor);
  return major ? `${currency} ${major.replace(/\B(?=(\d{3})+(?=\.))/g, ",")}` : `${currency} —`;
}
