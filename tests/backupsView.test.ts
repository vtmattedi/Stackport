import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveState, backupArchives, backupVerdict, scheduleText } from "../client/src/lib/backups.js";
import type { ScheduledBackupRun, ScheduledBackupStatus } from "../client/src/api/types.js";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const HOUR = 3_600_000;
const run = (over: Partial<ScheduledBackupRun> = {}): ScheduledBackupRun => ({
  id: "r1", scope: "full", scheduledFor: null, createdAt: NOW - HOUR, finishedAt: NOW, archiveState: "done", archiveError: null, archiveWarning: null, size: 10, sha256: null,
  localAvailable: true, uploadState: "disabled", uploadError: null, uploadAttempts: 0, uploadRetryAt: null, uploadedAt: null, bucket: null, objectKey: null, ...over,
});
const status = (over: { enabled?: boolean; weekday?: number | null; localAt?: number | null; uploadedAt?: number | null; runs?: ScheduledBackupRun[] } = {}): ScheduledBackupStatus => ({
  settings: { passphraseConfigured: true, b2: null, schedules: [{ scope: "full", enabled: over.enabled ?? true, timeUtc: "03:00", weekday: over.weekday ?? null, keepCount: 7, windowMinutes: 120, nextRun: null }] },
  runs: over.runs ?? [], latest: [{ scope: "full", localAt: over.localAt ?? null, uploadedAt: over.uploadedAt ?? null }], recoveringProjects: false,
});

test("an archive has one state for its file and its upload", () => {
  assert.equal(archiveState(run()).state, "On this server");
  assert.equal(archiveState(run({ uploadState: "done", localAvailable: false })).state, "In Backblaze");
  assert.deepEqual(archiveState(run({ uploadState: "failed" })), { state: "Here only: the upload failed", tone: "warn" });
  assert.equal(archiveState(run({ archiveState: "failed", uploadState: "disabled" })).tone, "bad");
});

test("archives of every kind are one list, newest first", () => {
  const manual = { id: "m", state: "done" as const, steps: [], file: "f", size: 1, error: null, createdAt: new Date(NOW).toISOString() };
  assert.deepEqual(backupArchives([manual], [run()], []).map(({ key }) => key), ["manual:m", "server:r1"]);
});

test("the verdict says when a restore would lose work", () => {
  assert.equal(backupVerdict(status({ enabled: false }), [], NOW).tone, "bad");
  assert.equal(backupVerdict(status({ localAt: NOW - HOUR }), [], NOW).tone, "ok");
  assert.equal(backupVerdict(status({ enabled: false, localAt: NOW - HOUR }), [], NOW).tone, "warn");
  assert.equal(backupVerdict(status({ localAt: NOW - 72 * HOUR }), [], NOW).tone, "warn");
  assert.equal(backupVerdict(status({ localAt: NOW - 72 * HOUR, weekday: 1 }), [], NOW).tone, "ok");
  assert.match(backupVerdict(status({ localAt: NOW - 24 * HOUR, runs: [run({ archiveState: "failed" })] }), [], NOW).title, /failed/);
});

test("a schedule reads as a sentence", () => {
  assert.equal(scheduleText({ timeUtc: "03:00", weekday: null }), "Every day at 03:00 UTC");
  assert.equal(scheduleText({ timeUtc: "04:30", weekday: 0 }), "Every Sunday at 04:30 UTC");
});
