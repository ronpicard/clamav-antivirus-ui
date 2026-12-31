import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { localizeDefaultConf } from "../features/config.js";
import { definitionsStatus } from "../features/definitions.js";
import { dnsNormalizeServersForApply, parseNmcliDeviceLine } from "../features/dns.js";
import { moveWithoutOverwrite } from "../features/quarantine.js";
import { windowsElevationScript } from "./elevate.js";
import { writeFileSafe } from "./files.js";
import { isInside, withoutNestedPaths } from "./paths.js";

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clamav-control-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("isInside compares whole path segments", () => {
  assert.equal(isInside("/dev", "/dev/null"), true);
  assert.equal(isInside("/dev", "/development"), false);
  assert.equal(isInside("/a/b", "/a"), false);
  assert.equal(isInside("/a", "/a/..b"), true);
});

test("nested and duplicate folders are dropped", () => {
  assert.deepEqual(withoutNestedPaths(["/a", "/a/b", "/c", "/c"]), ["/a", "/c"]);
});

test("a move never overwrites an existing file", async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, "source"), "new");
  await fs.writeFile(path.join(dir, "a.txt"), "existing");
  const target = await moveWithoutOverwrite(path.join(dir, "source"), path.join(dir, "a.txt"));
  assert.equal(path.basename(target), "a (1).txt");
  assert.equal(await fs.readFile(path.join(dir, "a.txt"), "utf8"), "existing");
  assert.equal(await fs.readFile(target, "utf8"), "new");
});

test("a write is backed up, and aborted when the backup fails", async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, "x.conf");
  assert.equal((await writeFileSafe(file, "one")).backup, null);
  const { backup } = await writeFileSafe(file, "two");
  assert.equal(await fs.readFile(backup, "utf8"), "one");
  // A folder cannot be copied as a file, which stands in for any failed backup.
  await assert.rejects(writeFileSafe(dir, "three"));
});

test("definitions are missing, present or unknown", async (t) => {
  const dir = await tempDir(t);
  assert.equal((await definitionsStatus([path.join(dir, "absent")])).installed, null);
  assert.equal((await definitionsStatus([dir])).installed, false);
  await fs.writeFile(path.join(dir, "daily.cld"), "");
  assert.equal((await definitionsStatus([dir])).installed, true);
});

test("default configs use the platform's own folders", () => {
  const conf = "LocalSocket /run/clamav/clamd.ctl\nDatabaseDirectory /var/lib/clamav\n";
  assert.equal(
    localizeDefaultConf(conf, "darwin", "/opt/homebrew/etc/clamav/clamd.conf"),
    "LocalSocket /opt/homebrew/var/run/clamav/clamd.sock\nDatabaseDirectory /opt/homebrew/var/lib/clamav\n",
  );
  assert.equal(
    localizeDefaultConf(conf, "win32", "C:\\Program Files\\ClamAV\\clamd.conf"),
    "DatabaseDirectory C:\\Program Files\\ClamAV\\database\n",
  );
  assert.equal(localizeDefaultConf(conf, "linux", "/etc/clamav/clamd.conf"), conf);
});

test("nmcli lines keep escaped colons in connection names", () => {
  assert.deepEqual(parseNmcliDeviceLine("wlan0:Home\\: 5GHz"), { device: "wlan0", name: "Home: 5GHz" });
});

test("custom DNS servers must be real IPv4 addresses", () => {
  assert.deepEqual(dnsNormalizeServersForApply("automatic", {}), { servers: [] });
  assert.ok(dnsNormalizeServersForApply("custom", { primary: "999.1.1.1" }).error);
});

test("PowerShell elevation quotes the command as one literal", () => {
  assert.match(windowsElevationScript(`echo "it's"`), /'\/c','echo "it''s"' -Verb RunAs/);
});
