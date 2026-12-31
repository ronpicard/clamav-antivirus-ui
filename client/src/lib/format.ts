export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "less than a second";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const DAY = 86_400_000;
export const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** Whole calendar days between two moments; positive when `at` is before `now`. */
export const daysAgo = (at: number, now = Date.now()) => Math.round((startOfDay(now) - startOfDay(at)) / DAY);

/** "Today at 14:05", "Yesterday at …", "Monday at …", "3 Mar at …". */
export function formatWhen(at: number, now = Date.now()): string {
  const time = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = daysAgo(at, now);
  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;
  if (days === -1) return `Tomorrow at ${time}`;
  if (Math.abs(days) < 7) return `${new Date(at).toLocaleDateString([], { weekday: "long" })} at ${time}`;
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const date = new Date(at).toLocaleDateString([], {
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
  });
  return `${date} at ${time}`;
}

export function formatAge(at: number, now = Date.now()): string {
  const days = daysAgo(at, now);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** The folder a path is in, with the home folder shortened to ~. */
export function shortFolder(p: string): string {
  const folder = p.replace(/[\\/][^\\/]*$/, "") || "/";
  return shortPath(folder);
}

let home = "";
/** Called once the helper has said where the home folder is. */
export const setHome = (folder: string) => {
  home = folder.replace(/[\\/]+$/, "");
};

export const isInHome = (p: string) => !!home && (p === home || (p.startsWith(home) && /[\\/]/.test(p[home.length])));

export const shortPath = (p: string) => (isInHome(p) ? `~${p.slice(home.length)}` : p);

/** Lowercase the opening word of a phrase used mid-sentence, leaving "Sunday" and "PM" alone. */
export const midSentence = (phrase: string) =>
  phrase.replace(/^(Today|Yesterday|Tomorrow|Every|On)\b/, (word) => word.toLowerCase());
