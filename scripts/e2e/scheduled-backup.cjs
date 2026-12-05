// Run with the normal test setup. The source and destination use disposable Docker resources.
if (process.env.NODE_ENV !== 'test' || !process.env.SQLITE_PATH) throw new Error('Load tests/setup.ts before this smoke test.');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { setTimeout: delay } = require('node:timers/promises');
const { closeDatabase, initializeDatabase, getDatabase } = require('../../src/config/database.ts');
const { config } = require('../../src/config/env.ts');
const { createProject } = require('../../src/modules/projects/operations.ts');
const { expectedComposeProjectName } = require('../../src/modules/projects/workspace.ts');
const { DockerVolumeEngine } = require('../../src/modules/backup/volumeEngine.ts');
const { fullDeps } = require('../../src/modules/backup/fullBackup.ts');
const { ScheduledBackupWorker, scheduledDownload } = require('../../src/modules/backup/scheduledBackups.ts');
const { queueBackupNow, backupRun } = require('../../src/modules/backup/scheduledRuns.ts');
const { saveBackupSettings, getBackupSettings } = require('../../src/modules/backup/scheduledSettings.ts');
const { receiveUpload, inspectFull, confirmFull, finishProjects, readPlan, restoreDeps, restoreDir } = require('../../src/modules/backup/fullRestore.ts');
const { restoreBackup } = require('../../src/modules/backup/restore.ts');

const suffix = randomUUID().slice(0, 8);
const sourceName = `sp-source-db-${suffix}`;
const targetName = `sp-target-db-${suffix}`;
const stoppedName = `sp-stopped-sibling-${suffix}`;
const helper = new DockerVolumeEngine('stackport:ci');
const postgres = 'postgres:17-alpine';
const passphrase = 'disposable archive recovery fixture';
const volumes = [];

async function watchControlPlane() {
  const server = createServer((_request, response) => response.end('ready'));
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket) => socket.on('message', (message) => socket.send(message)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `127.0.0.1:${server.address().port}`;
  const socket = new WebSocket(`ws://${base}`);
  await once(socket, 'open');
  const controller = new AbortController();
  let count = 0;
  const running = (async () => {
    while (!controller.signal.aborted) {
      const echo = once(socket, 'message', { signal: AbortSignal.timeout(2500) });
      socket.send('heartbeat');
      const [response, [message]] = await Promise.all([fetch(`http://${base}`, { signal: AbortSignal.timeout(2500) }), echo]);
      assert.equal(await response.text(), 'ready');
      assert.equal(String(message), 'heartbeat');
      count++;
      await delay(75);
    }
  })().then(() => null, (error) => error);
  return async () => {
    controller.abort();
    const error = await running;
    socket.terminate();
    const closed = once(sockets, 'close');
    sockets.close();
    await closed;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (error) throw error;
    assert.ok(count > 1, 'the control plane answered repeatedly during the backup');
    console.log(`Control plane answered ${count} HTTP and WebSocket probes during backup.`);
  };
}

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 30_000 });
  if (result.status !== 0) throw new Error(`${args.slice(0, 2).join(' ')}: ${result.stderr || result.error}`);
  return result.stdout.trim();
}

async function until(check, description) {
  const deadline = Date.now() + 60_000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}.`);
    await delay(150);
  }
}

function startPostgres(name, compose, volume) {
  docker(['run', '-d', '--pull=never', '--network', 'none', '--name', name,
    '--label', `com.docker.compose.project=${compose}`,
    '--mount', `type=volume,src=${volume},dst=/var/lib/postgresql/data`,
    '-e', 'POSTGRES_PASSWORD=disposable-fixture-password', postgres]);
}

function postgresAcceptsConnections(name) {
  const result = spawnSync('docker', ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { encoding: 'utf8', timeout: 5000 });
  return result.status === 0;
}

function query(name, sql) {
  return docker(['exec', name, 'psql', '-U', 'postgres', '-tA', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
}

(async () => {
  const worker = new ScheduledBackupWorker();
  try {
    const source = initializeDatabase();
    const project = createProject({ name: `scheduled-postgres-${suffix}`, sourceType: 'github', githubRepo: 'fixture/project' });
    const sourceCompose = expectedComposeProjectName(project);
    const sourceVolume = `${sourceCompose}_custom_database`;
    volumes.push(sourceVolume);
    docker(['volume', 'create', '--label', `com.docker.compose.project=${sourceCompose}`, '--label', 'com.docker.compose.volume=database', sourceVolume]);
    startPostgres(sourceName, sourceCompose, sourceVolume);
    docker(['create', '--pull=never', '--name', stoppedName, '--label', `com.docker.compose.project=${sourceCompose}`,
      '--entrypoint', '/bin/true', 'stackport:ci']);
    const originalContainerId = docker(['inspect', '--format', '{{.Id}}', sourceName]);
    const originalStartedAt = docker(['inspect', '--format', '{{.State.StartedAt}}', sourceName]);
    await until(() => postgresAcceptsConnections(sourceName), 'source PostgreSQL');
    query(sourceName, "CREATE TABLE recovery_probe (value text NOT NULL); INSERT INTO recovery_probe VALUES ('restored from a scheduled backup');");
    fullDeps.engine = async () => helper;
    saveBackupSettings(source, { passphrase }, Date.now());
    const run = queueBackupNow(source, 'full', Date.now());
    const finishProbes = await watchControlPlane();
    worker.start();
    try {
      await until(() => {
        const state = backupRun(source, run.id);
        if (state.archive_state === 'failed') throw new Error(state.archive_error);
        worker.wake();
        return state.archive_state === 'done';
      }, 'a verified scheduled full backup');
    } finally { await finishProbes(); }
    await worker.stop();
    await until(() => postgresAcceptsConnections(sourceName), 'source recovery');
    assert.deepEqual(await helper.runningContainerIds(sourceCompose), [originalContainerId]);
    assert.equal(docker(['inspect', '--format', '{{.State.StartedAt}}', sourceName]), originalStartedAt, 'the scheduled backup never restarted PostgreSQL');
    assert.equal(docker(['inspect', '--format', '{{.State.Status}}', stoppedName]), 'created');
    const archive = scheduledDownload(source, run.id);
    assert.ok(archive);

    // Simulate a fresh installation on the same test Docker daemon with a separate data root.
    closeDatabase();
    const target = path.join(path.dirname(config.sqlitePath), 'fresh-installation');
    config.sqlitePath = path.join(target, 'stackport.sqlite');
    config.deployRoot = path.join(target, 'repos');
    config.scriptsDir = path.join(target, 'scripts');
    const destination = initializeDatabase();
    await receiveUpload(fs.createReadStream(archive.path), archive.size);
    const preview = await inspectFull(passphrase, destination);
    assert.equal(preview.projects.length, 1);
    assert.ok(preview.findings.some((finding) => finding.message.includes('_custom_database')));
    assert.ok(preview.findings.some((finding) => finding.message.includes('copied online')));

    restoreDeps.engine = async () => helper;
    restoreDeps.publish = async () => undefined;
    restoreDeps.hostRestoreStatus = async () => ({ state: 'done', output: '' });
    // The detached host updater is outside this fixture. Perform its real offline restore locally.
    restoreDeps.launchHostRestore = async () => {
      closeDatabase();
      restoreBackup({ archivePath: path.join(restoreDir(), 'parts', 'parts', 'instance.spbackup'), passphrase, mode: 'recover' });
      const restored = initializeDatabase();
      // Keep restored Docker names independent on the one test daemon.
      restored.prepare("DELETE FROM sqlite_sequence WHERE name = 'projects'").run();
      restored.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('projects', ?)").run(project.id + 100);
    };
    await confirmFull({ previewId: preview.previewId, passphrase, mode: 'recover', confirm: preview.confirmName }, destination);
    assert.equal(getBackupSettings(getDatabase()).passphraseConfigured, false);
    restoreDeps.deploy = async () => assert.fail('A restored custom volume requires review before starting');
    await finishProjects(passphrase);
    await until(() => readPlan() === null, 'the full restore');
    const restored = getDatabase().prepare('SELECT id, paused FROM projects WHERE name = ?').get(project.name);
    assert.equal(restored.paused, 1);
    const compose = expectedComposeProjectName({ id: restored.id, name: project.name });
    const volume = `${compose}_custom_database`;
    volumes.push(volume);
    assert.ok(await helper.volumeExists(volume));
    startPostgres(targetName, compose, volume);
    await until(() => postgresAcceptsConnections(targetName), 'restored PostgreSQL');
    assert.equal(query(targetName, 'SELECT value FROM recovery_probe;'), 'restored from a scheduled backup');
    console.log('Scheduled full backup restored a real PostgreSQL database into a fresh instance.');
  } finally {
    await worker.stop();
    for (const name of [sourceName, stoppedName, targetName]) spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8', timeout: 15_000 });
    for (const volume of volumes) spawnSync('docker', ['volume', 'rm', volume], { encoding: 'utf8', timeout: 15_000 });
    closeDatabase();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
