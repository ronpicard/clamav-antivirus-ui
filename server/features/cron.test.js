import assert from "node:assert/strict";
import test from "node:test";
import { appendJob, parseJobs, removeJob, taskCommand, validateJob, withPresetJobs } from "./cron.js";

const CRONTAB = "MAILTO=me\n# mine\n0 1 * * * backup\n\n# ClamAV Control: weekly scan\n30 3 * * 0 scan\n";

test("jobs exclude comments, blank lines and variables", () => {
  assert.deepEqual(parseJobs(CRONTAB).map((job) => job.line), ["0 1 * * * backup", "30 3 * * 0 scan"]);
});

test("a job starts on its own line when the crontab lacks a final newline", () => {
  const next = appendJob("0 1 * * * a", { schedule: "0 2 * * *", command: "b" });
  assert.equal(next, "0 1 * * * a\n0 2 * * * b\n");
});

test("newlines in any field are rejected", () => {
  const valid = { schedule: "0 2 * * *", command: "b", comment: "note" };
  assert.equal(validateJob(valid), null);
  for (const field of Object.keys(valid)) {
    assert.match(validateJob({ ...valid, [field]: `${valid[field]}\n* * * * * evil` }), /newlines|five/);
  }
});

test("removing a job keeps comments the app did not write", () => {
  const withoutMine = removeJob(CRONTAB, 0, "0 1 * * * backup");
  assert.match(withoutMine, /# mine\n/);
  assert.doesNotMatch(withoutMine, /backup/);
  assert.doesNotMatch(removeJob(CRONTAB, 1), /ClamAV Control|scan/);
});

test("a job that changed since it was listed is not removed", () => {
  assert.equal(removeJob(CRONTAB, 0, "0 1 * * * something-else"), null);
  assert.equal(removeJob(CRONTAB, 9), null);
});

const PRESET = {
  schedule: "15 2 * * *",
  command: "'/opt/homebrew/bin/freshclam' --stdout",
  comment: "ClamAV Control: nightly definitions",
};

test("presets are added once", () => {
  const first = withPresetJobs("0 1 * * * backup\n", [PRESET]);
  assert.deepEqual(first.added, [PRESET.comment]);
  assert.deepEqual(withPresetJobs(first.next, [PRESET]), { next: first.next, added: [] });
});

test("a preset with a bare binary name is replaced, not duplicated", () => {
  const old = `# ${PRESET.comment}\n15 2 * * * freshclam --stdout\n0 1 * * * backup\n`;
  const { next } = withPresetJobs(old, [PRESET]);
  assert.equal(parseJobs(next).length, 2);
  assert.match(next, /homebrew/);
});

test("a percent sign in a folder name does not cut the cron command short", () => {
  const command = taskCommand("scan", ["/home/me/100% done"]);
  assert.match(command, /'\/home\/me\/100\\% done'/);
  assert.doesNotMatch(command, /(?<!\\)%/);
});
