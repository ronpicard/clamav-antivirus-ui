/** Starts the real helper with a throwaway home folder and a stand-in `crontab`. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// The helper has no crontab on Windows, and the stand-in is a shell script.
const skip = process.platform === "win32";

const FAKE_CRONTAB = `#!/bin/sh
if [ "$1" = "-l" ]; then
  if [ -f "$CRON_FILE.deny" ]; then echo "crontab: Operation not permitted" >&2; exit 1; fi
  if [ ! -f "$CRON_FILE" ]; then echo "no crontab for test" >&2; exit 1; fi
  cat "$CRON_FILE"
else
  cat > "$CRON_FILE.new"
  if grep -q '^99 ' "$CRON_FILE.new"; then echo "bad minute" >&2; exit 1; fi
  mv "$CRON_FILE.new" "$CRON_FILE"
fi
`;

/** Finds files containing BAD, like clamscan -v --move would. SLOW in a file holds the scan up. */
const FAKE_CLAMSCAN = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "ClamAV 9.8.7/12345/Thu Dec 31 2026"; exit 0; fi
for arg; do
  case "$arg" in --move=*) move="\${arg#--move=}" ;; esac
  target="$arg"
done
code=0
for file in $(find "$target" -type f); do
  echo "Scanning $file"
  if grep -q SLOW "$file"; then exec sleep 20; fi
  if grep -q BAD "$file"; then
    echo "$file: Test.Bad FOUND"
    mv "$file" "$move/" && echo "$file: moved to '$move/$(basename "$file")'"
    code=1
  else
    echo "$file: OK"
  fi
done
exit $code
`;

let home, base, helper, cronFile;

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

async function request(route, method = "GET", body) {
  const response = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  if (skip) return;
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clamav-control-test-")));
  cronFile = path.join(home, "cron");
  const bin = path.join(home, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "crontab"), FAKE_CRONTAB, { mode: 0o755 });
  await fs.writeFile(path.join(bin, "clamscan"), FAKE_CLAMSCAN, { mode: 0o755 });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  helper = spawn(process.execPath, [path.join(import.meta.dirname, "index.js")], {
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      CRON_FILE: cronFile,
      PORT: String(port),
      SCAN_ROOT: path.join(home, "scan"),
      QUARANTINE_DIR: path.join(home, "quarantine"),
      CLAMAV_GUI_NO_ELEVATE: "1",
      CLAMAV_GUI_EXIT_WITH_PARENT: "1",
    },
    stdio: ["pipe", "ignore", "ignore"],
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(`${base}/api/ready`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("helper did not start");
});

after(async () => {
  helper?.kill();
  if (home) await fs.rm(home, { recursive: true, force: true });
});

test("a rejected schedule is reported and the helper keeps running", { skip }, async () => {
  const reply = await request("/api/cron", "POST", { schedule: "99 3 * * *", command: "x" });
  assert.equal(reply.status, 500);
  assert.match(reply.body.error, /bad minute/);
  assert.equal((await request("/api/ready")).status, 200);
});

test("an unreadable crontab is never overwritten", { skip }, async () => {
  await fs.writeFile(cronFile, "0 1 * * * precious\n");
  await fs.writeFile(`${cronFile}.deny`, "");
  const reply = await request("/api/cron", "POST", { schedule: "0 2 * * *", command: "new" });
  await fs.rm(`${cronFile}.deny`);
  assert.equal(reply.status, 500);
  assert.equal(await fs.readFile(cronFile, "utf8"), "0 1 * * * precious\n");
});

test("concurrent additions all survive", { skip }, async () => {
  await Promise.all(
    [1, 2, 3, 4].map((n) => request("/api/cron", "POST", { schedule: `${n} 2 * * *`, command: `job${n}` })),
  );
  const crontab = await fs.readFile(cronFile, "utf8");
  for (const n of [1, 2, 3, 4]) assert.match(crontab, new RegExp(`job${n}\n`));
});

test("restoring keeps the file already on the Desktop", { skip }, async () => {
  await fs.mkdir(path.join(home, "Desktop"), { recursive: true });
  await fs.writeFile(path.join(home, "Desktop", "a.txt"), "mine");
  await fs.writeFile(path.join(home, "quarantine", "a.txt"), "restored");
  const { body } = await request("/api/quarantine/restore", "POST", { name: "a.txt" });
  assert.equal(path.basename(body.restoredTo), "a (1).txt");
  assert.equal(await fs.readFile(path.join(home, "Desktop", "a.txt"), "utf8"), "mine");
});

test("quarantine names cannot leave the folder", { skip }, async () => {
  const reply = await request("/api/quarantine/delete", "POST", { name: "../cron" });
  assert.equal(reply.status, 400);
});

async function makeFile(relative, content) {
  const file = path.join(home, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

async function until(check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out");
}

const scanFinished = () => until(async () => (await request("/api/scan/active")).body.scanId === null);

test("a found file can be traced, checked and put back where it was", { skip }, async () => {
  const bad = await makeFile("Documents/deep/bad.txt", "BAD");
  assert.equal((await request("/api/scan/start", "POST", { mode: "custom", paths: [path.join(home, "Documents")] })).status, 200);
  await scanFinished();

  const [latest] = (await request("/api/scan/history")).body.items;
  assert.equal(latest.infectedCount, 1);
  assert.equal(latest.threats[0].threat, "Test.Bad");
  assert.equal(latest.threats[0].file, bad);

  const item = (await request("/api/quarantine")).body.items.find(({ name }) => name === "bad.txt");
  assert.equal(item.originalPath, bad);
  assert.equal(item.threat, "Test.Bad");
  const { body: inspected } = await request("/api/quarantine/inspect", "POST", { name: "bad.txt" });
  assert.equal(inspected.sha256, crypto.createHash("sha256").update("BAD").digest("hex"));

  const { body } = await request("/api/quarantine/restore", "POST", { name: "bad.txt", exclude: true });
  assert.equal(body.restoredTo, bad);
  assert.deepEqual((await request("/api/settings")).body.exclusions, [bad]);
  await request("/api/settings", "PUT", { exclusions: [] });
  await fs.rm(bad);
});

test("only one scan runs at a time, and it can be stopped", { skip }, async () => {
  await makeFile("Slow/a.txt", "SLOW");
  const start = () => request("/api/scan/start", "POST", { mode: "custom", paths: [path.join(home, "Slow")] });
  const { body } = await start();
  assert.equal((await start()).status, 409);
  assert.equal((await request("/api/scan/active")).body.scanId, body.scanId);
  await request("/api/scan/cancel", "POST", { id: body.scanId });
  await scanFinished();
  assert.equal((await request("/api/scan/history")).body.items[0].status, "cancelled");
  await request("/api/scan/history/clear", "POST");
  assert.deepEqual((await request("/api/scan/history")).body.items, []);
});

test("scans outside the home folder are refused", { skip }, async () => {
  const reply = await request("/api/scan/start", "POST", { mode: "custom", paths: [home, "/etc"] });
  assert.equal(reply.status, 400);
});

test("settings that would switch protection off are refused", { skip }, async () => {
  for (const change of [
    { exclusions: [home] },
    { exclusions: ["/"] },
    { exclusions: ["relative"] },
    { watchedFolders: [] },
    { watchedFolders: [path.join(home, "missing")] },
  ]) {
    assert.equal((await request("/api/settings", "PUT", change)).status, 400, JSON.stringify(change));
  }
  assert.deepEqual((await request("/api/settings")).body, { watchedFolders: null, exclusions: [] });
});

test("the folder picker stays inside the home folder", { skip }, async () => {
  await makeFile("Pictures/fine.txt", "fine");
  const { body } = await request(`/api/browse?path=${encodeURIComponent(path.join(home, "Pictures"))}`);
  assert.equal(body.parent, home);
  assert.deepEqual(body.items.map(({ name }) => name), ["fine.txt"]);
  assert.equal((await request("/api/browse?path=/etc")).status, 400);
  assert.equal((await request("/api/browse?path=../..")).status, 400);
  assert.equal((await request("/api/browse?path=nowhere")).status, 404);
});

test("a schedule can be created, paused and moved without writing cron syntax", { skip }, async () => {
  await fs.writeFile(cronFile, "0 1 * * * mine\n");
  await makeFile("Pictures/fine.txt", "fine");
  await request("/api/cron", "POST", { kind: "scan", paths: [path.join(home, "Pictures")], schedule: "0 12 * * 0" });
  const scan = async () => (await request("/api/cron")).body.jobs[1];
  let job = await scan();
  assert.equal(job.kind, "scan");
  assert.equal(job.name, "Scan Pictures");
  assert.equal((await request("/api/cron/1/change", "POST", { line: "stale", paused: true })).status, 409);
  await request("/api/cron/1/change", "POST", { line: job.line, paused: true });
  job = await scan();
  assert.equal(job.paused, true);
  assert.ok((await fs.readFile(cronFile, "utf8")).split("\n").some((line) => line.startsWith("#PAUSED# 0 12")));
  await request("/api/cron/1/change", "POST", { line: job.line, paused: false, schedule: "5 6 * * *" });
  job = await scan();
  assert.equal(job.paused, false);
  assert.equal(job.schedule, "5 6 * * *");
  assert.match(await fs.readFile(cronFile, "utf8"), /^0 1 \* \* \* mine$/m);
});

test("the ClamAV version is reported", { skip }, async () => {
  const { clamav, paths } = (await request("/api/health")).body;
  assert.equal(clamav.version, "9.8.7");
  assert.equal(clamav.signatureVersion, "12345");
  assert.equal(paths.home, home);
});

test("requests from other origins are refused", { skip }, async () => {
  const response = await fetch(`${base}/api/ready`, { headers: { Origin: "https://evil.example" } });
  assert.equal(response.status, 403);
});

test("unknown API routes answer with JSON", { skip }, async () => {
  assert.equal((await request("/api/nope")).status, 404);
});

test("the helper exits when the desktop shell goes away", { skip }, async () => {
  const exited = once(helper, "exit");
  helper.stdin.end();
  assert.deepEqual(await exited, [0, null]);
});
