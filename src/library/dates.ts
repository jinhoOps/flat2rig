const two = (n: number) => String(n).padStart(2, "0");

/** "오늘 14:32", "12월 15일", or with the year when it is not this one. */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (d.toDateString() === now.toDateString()) return `오늘 ${two(d.getHours())}:${two(d.getMinutes())}`;
  const year = d.getFullYear() === now.getFullYear() ? "" : `${d.getFullYear()}년 `;
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/** How long ago a save was: "방금", "5분 전", else its date. */
export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  return shortDate(iso, new Date(now));
}
