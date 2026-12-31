/** A quarantine folder reached through a link must still be recognized, or its files are quarantined again and again. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clamav-control-links-")));
fs.mkdirSync(path.join(root, "real", "quarantine"), { recursive: true });
fs.symlinkSync(path.join(root, "real"), path.join(root, "link"), "junction");
process.env.QUARANTINE_DIR = path.join(root, "link", "quarantine");
process.env.SCAN_ROOT = path.join(root, "scan");
const { shouldSkipRealtimePath } = await import("./realtime.js");
const { exclusionArgs } = await import("./clamscan-args.js");
const { excludedScanDirs } = await import("./scan-targets.js");

after(() => fs.rmSync(root, { recursive: true, force: true }));

test("the quarantine is skipped by either path", () => {
  assert.equal(shouldSkipRealtimePath(path.join(root, "link", "quarantine", "x")), true);
  assert.equal(shouldSkipRealtimePath(path.join(root, "real", "quarantine", "x")), true);
  assert.equal(shouldSkipRealtimePath(path.join(root, "real", "x")), false);
  assert.ok(excludedScanDirs().includes(path.join(root, "real", "quarantine")));
});

test("exclusions match the exact path only", () => {
  const args = exclusionArgs(["/home/me/a+b (1).txt"]);
  const pattern = new RegExp(args.at(-1).replace("--exclude=", ""));
  assert.match("/home/me/a+b (1).txt", pattern);
  assert.doesNotMatch("/home/me/aab 1.txt", pattern);
  assert.doesNotMatch("/home/me/a+b (1).txt.exe", pattern);
});
