"use client";

export function assessPassword(password: string): { label: "Weak" | "Fair" | "Strong"; level: number } {
  if (!password) return { label: "Weak", level: 0 };
  const lower = password.toLowerCase();
  const predictable = /^(password|qwerty|letmein|welcome|admin|changeme)|^(.)\1+$/.test(lower)
    || /^(0123|1234|2345|3456|4567|5678|6789|abcd|qwer)/.test(lower)
    || ["password", "welcome", "letmein", "qwerty", "admin", "proposal"].some((word) => lower.includes(word));
  if (predictable) return { label: "Weak", level: 1 };
  const classes = [/[a-z]/.test(password), /[A-Z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)].filter(Boolean).length;
  if (password.length >= 16 && classes >= 3) return { label: "Strong", level: 3 };
  if (password.length >= 12 && classes >= 2) return { label: "Fair", level: 2 };
  return { label: "Weak", level: 1 };
}

export function PasswordStrength({ password, id = "password-requirements" }: { password: string; id?: string }) {
  if (!password) return <div className="password-strength strength-neutral"><div className="strength-track" aria-hidden="true"><span /></div><span className="strength-copy">Password strength</span><small id={id}>Use 12 to 128 characters. Avoid common or repeated patterns.</small></div>;
  const result = assessPassword(password);
  return <div className={`password-strength strength-${result.label.toLowerCase()}`} aria-live="polite">
    <div className="strength-track" aria-hidden="true"><span style={{ width: `${result.level * 33.333}%` }} /></div>
    <span className="strength-copy">Strength: {result.label}</span>
    <small id={id}>Use 12 to 128 characters. Avoid common or repeated patterns.</small>
  </div>;
}
