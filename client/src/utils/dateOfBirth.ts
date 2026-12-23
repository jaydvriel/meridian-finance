/**
 * Compute whole-year age from an ISO YYYY-MM-DD date of birth.
 */
export function computeAgeFromDob(dob: string | null | undefined, now = new Date()): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [yStr, mStr, dStr] = dob.split('-');
  const birthYear = Number(yStr);
  const birthMonth = Number(mStr);
  const birthDay = Number(dStr);
  if (!Number.isFinite(birthYear) || !Number.isFinite(birthMonth) || !Number.isFinite(birthDay)) {
    return null;
  }

  let age = now.getFullYear() - birthYear;
  const curMonth = now.getMonth() + 1;
  const curDay = now.getDate();
  if (curMonth < birthMonth || (curMonth === birthMonth && curDay < birthDay)) {
    age -= 1;
  }
  return age >= 0 && age <= 120 ? age : null;
}

/**
 * Compute the ISO YYYY-MM-DD date when someone born on `dob` reaches `targetAge`.
 */
export function computeDateAtAge(
  dob: string | null | undefined,
  targetAge: number | null | undefined,
): string | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob) || targetAge == null || !Number.isFinite(targetAge)) {
    return null;
  }
  const [yStr, mStr, dStr] = dob.split('-');
  const birthYear = Number(yStr);
  if (!Number.isFinite(birthYear)) return null;
  const targetYear = birthYear + Math.round(targetAge);
  return `${targetYear}-${mStr}-${dStr}`;
}
