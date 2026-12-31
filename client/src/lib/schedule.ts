import { formatWhen } from "./format.ts";

export type Plan = {
  frequency: "hourly" | "daily" | "weekly" | "monthly";
  /** HH:MM, 24-hour. Hourly plans only use the minutes. */
  time: string;
  weekday: number;
  monthday: number;
};

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function toCron({ frequency, time, weekday, monthday }: Plan): string {
  const [hour, minute] = time.split(":").map(Number);
  if (frequency === "hourly") return `${minute} * * * *`;
  if (frequency === "daily") return `${minute} ${hour} * * *`;
  if (frequency === "weekly") return `${minute} ${hour} * * ${weekday}`;
  return `${minute} ${hour} ${monthday} * *`;
}

/** The plan behind a cron schedule, or null when it is more complicated than the form can show. */
export function fromCron(schedule: string): Plan | null {
  const match = schedule.trim().match(/^(\d{1,2}) (\d{1,2}|\*) (\d{1,2}|\*) \* ([0-7]|\*)$/);
  if (!match) return null;
  const [, minute, hour, monthday, weekday] = match;
  const plan: Plan = {
    frequency: "daily",
    time: `${(hour === "*" ? "0" : hour).padStart(2, "0")}:${minute.padStart(2, "0")}`,
    weekday: weekday === "*" ? 1 : Number(weekday) % 7,
    monthday: monthday === "*" ? 1 : Number(monthday),
  };
  if (hour === "*") return monthday === "*" && weekday === "*" ? { ...plan, frequency: "hourly" } : null;
  if (monthday !== "*" && weekday !== "*") return null;
  if (weekday !== "*") return { ...plan, frequency: "weekly" };
  if (monthday !== "*") return { ...plan, frequency: "monthly" };
  return plan;
}

const ordinal = (n: number) =>
  `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

export function describePlan({ frequency, time, weekday, monthday }: Plan): string {
  const [hour, minute] = time.split(":").map(Number);
  if (frequency === "hourly") return `Every hour, ${minute === 0 ? "on the hour" : `${minute} min past`}`;
  const at = new Date(2000, 0, 1, hour, minute).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (frequency === "daily") return `Every day at ${at}`;
  if (frequency === "weekly") return `Every ${WEEKDAYS[weekday]} at ${at}`;
  return `On the ${ordinal(monthday)} of each month at ${at}`;
}

export function describeCron(schedule: string): string {
  const plan = fromCron(schedule);
  return plan ? describePlan(plan) : `Cron schedule ${schedule}`;
}

/** The next time a plan runs, in local time like cron itself. */
export function nextRun(plan: Plan, now = new Date()): Date {
  const [hour, minute] = plan.time.split(":").map(Number);
  const next = new Date(now);
  next.setSeconds(0, 0);
  if (plan.frequency === "hourly") {
    next.setMinutes(minute);
    if (next <= now) next.setHours(next.getHours() + 1);
    return next;
  }
  next.setHours(hour, minute);
  const matches = () =>
    plan.frequency === "daily" ||
    (plan.frequency === "weekly" ? next.getDay() === plan.weekday : next.getDate() === plan.monthday);
  while (next <= now || !matches()) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, minute);
  }
  return next;
}

export function describeNextRun(schedule: string, now = new Date()): string | null {
  const plan = fromCron(schedule);
  return plan && formatWhen(nextRun(plan, now).getTime(), now.getTime());
}
