import assert from "node:assert/strict";
import test from "node:test";
import { parseScanOutputLine } from "./scan-output.js";
import { classifyRealtimeResult, shouldSkipRealtimePath } from "./realtime.js";

const CASES = [
  ["/a/x.txt: OK", { kind: "ok", filePath: "/a/x.txt" }],
  ["/a/empty: Empty file", { kind: "ok", filePath: "/a/empty" }],
  ["/a/odd: name.txt: OK", { kind: "ok", filePath: "/a/odd: name.txt" }],
  ["/a/x: Eicar-Test FOUND", { kind: "found", filePath: "/a/x", detail: "Eicar-Test FOUND" }],
  ["/a/x (real path: '/b/x'): moved to '/q/x'", { kind: "moved", filePath: "/a/x (real path: '/b/x')", detail: "/q/x" }],
  ["/a/locked: Access denied", { kind: "skip", filePath: "/a/locked", detail: "Access denied" }],
  [
    "WARNING: Can't open file /a/locked for safe quarantine action: Can't open file or directory",
    { kind: "skip", filePath: "/a/locked", detail: "Can't open file or directory" },
  ],
  ["Scanning /a/x", { kind: "scanning", filePath: "/a/x" }],
  ["ERROR: Can't unlink '/a/x' after linking into quarantine: Permission denied", null],
  ["Infected files: 0", null],
  ["", null],
];

for (const [line, expected] of CASES) {
  test(`parses ${JSON.stringify(line)}`, () => assert.deepEqual(parseScanOutputLine(line), expected));
}

test("a clean file whose name contains “found” is not a threat", () => {
  const result = classifyRealtimeResult({ code: 0, stdout: "/a/lost-and-found.txt: OK\n", stderr: "" });
  assert.equal(result.status, "clean");
});

test("a real-time threat reports its signature name", () => {
  const result = classifyRealtimeResult({ code: 1, stdout: "/a/x: Eicar-Test FOUND\n", stderr: "" });
  assert.deepEqual(result, { status: "threat", detail: "Eicar-Test" });
});

test("scanner failures are errors, never clean", () => {
  assert.equal(classifyRealtimeResult({ code: 2, stdout: "", stderr: "no database" }).status, "error");
  assert.equal(classifyRealtimeResult({ code: null, stdout: "", stderr: "" }).status, "error");
});

test("real-time skips scratch files but not look-alikes", () => {
  assert.equal(shouldSkipRealtimePath("/tmp/20261231_120000-scantemp.ab12/part"), true);
  assert.equal(shouldSkipRealtimePath("/home/me/app.log"), true);
  assert.equal(shouldSkipRealtimePath("/home/me/development/x.bin"), false);
});
