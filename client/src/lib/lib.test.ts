import assert from "node:assert/strict";
import test from "node:test";
import { formatDuration, formatWhen, midSentence, setHome, shortFolder, shortPath } from "./format.ts";
import { protectionProblems } from "./health.ts";
import { describeCron, fromCron, nextRun, toCron, type Plan } from "./schedule.ts";
import type { Health } from "./types.ts";

const now = new Date(2026, 11, 31, 14, 0); // a Thursday

test("plans survive the trip through cron syntax", () => {
  const base: Plan = { frequency: "daily", time: "03:05", weekday: 1, monthday: 1 };
  const plans: Plan[] = [
    base,
    { ...base, frequency: "hourly", time: "00:20" },
    { ...base, frequency: "weekly", weekday: 6 },
    { ...base, frequency: "monthly", monthday: 28 },
  ];
  for (const plan of plans) assert.deepEqual(fromCron(toCron(plan)), plan);
});

test("schedules the form can't show are left as they are", () => {
  for (const cron of ["*/5 * * * *", "0 1 1 1 *", "0 1 1 * 1", "0 * * * 1", "@daily"]) {
    assert.equal(fromCron(cron), null, cron);
    assert.equal(describeCron(cron), `Cron schedule ${cron}`);
  }
  assert.equal(fromCron("0 1 * * 7")?.weekday, 0);
});

test("the next run is always ahead", () => {
  const next = (cron: string) => nextRun(fromCron(cron)!, now);
  assert.deepEqual(next("0 15 * * *"), new Date(2026, 11, 31, 15, 0));
  assert.deepEqual(next("0 14 * * *"), new Date(2027, 0, 1, 14, 0));
  assert.deepEqual(next("30 * * * *"), new Date(2026, 11, 31, 14, 30));
  assert.deepEqual(next("0 0 * * *"), new Date(2027, 0, 1, 0, 0));
  assert.deepEqual(next("30 3 * * 0"), new Date(2027, 0, 3, 3, 30));
  assert.deepEqual(next("0 1 31 * *"), new Date(2027, 0, 31, 1, 0));
});

test("times read naturally, also mid-sentence", () => {
  assert.match(formatWhen(now.getTime(), now.getTime()), /^Today at /);
  assert.equal(midSentence("Today at 2:00 PM"), "today at 2:00 PM");
  assert.equal(midSentence("Every Sunday at 3:30 AM"), "every Sunday at 3:30 AM");
  assert.equal(midSentence("Monday at 2:00 PM"), "Monday at 2:00 PM");
  assert.equal(formatDuration(200), "less than a second");
  assert.equal(formatDuration(3_725_000), "1 h 2 min");
});

test("only the user's own home folder becomes ~", () => {
  setHome("/Users/me");
  assert.equal(shortPath("/Users/me/Downloads"), "~/Downloads");
  assert.equal(shortFolder("/Users/me/a.txt"), "~");
  assert.equal(shortPath("/Users/me-too/a.txt"), "/Users/me-too/a.txt");
  setHome("C:\\Users\\me");
  assert.equal(shortPath("C:\\Users\\me\\a.txt"), "~\\a.txt");
});

const healthy = {
  clamav: { freshclamInstalled: true, clamdscanInstalled: true, definitionsInstalled: true, definitionsUpdatedAt: Date.now() },
  realtimeMonitor: { running: true },
  firewall: { active: true },
} as unknown as Health;

test("the overview lists what is wrong, most urgent first", () => {
  const ids = (clamav: object, rest: object = {}) =>
    protectionProblems({ ...healthy, ...rest, clamav: { ...healthy.clamav, ...clamav } } as Health).map(({ id }) => id);
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ clamdscanInstalled: false, definitionsInstalled: false }), ["install"]);
  assert.deepEqual(
    ids({ definitionsInstalled: false, definitionsUpdatedAt: null }, { realtimeMonitor: null, firewall: { active: false } }),
    ["definitions", "realtime", "firewall"],
  );
  assert.deepEqual(ids({ definitionsUpdatedAt: Date.now() - 30 * 86_400_000 }), ["stale"]);
});
