/** Starts the real helper with a throwaway home folder and a stand-in `crontab`. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
  home = await fs.mkdtemp(path.join(os.tmpdir(), "clamav-control-test-"));
  cronFile = path.join(home, "cron");
  const bin = path.join(home, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "crontab"), FAKE_CRONTAB, { mode: 0o755 });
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
