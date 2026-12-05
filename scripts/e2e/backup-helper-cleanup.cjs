// Run with tests/setup.ts and a Docker daemon that can mount the Linux test temp directory.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DockerVolumeEngine, reconcileBackupHelpers } = require('../../src/modules/backup/volumeEngine.ts');
const { currentVolumeRoots } = require('../../src/modules/deployments/compose/managedVolumes.ts');

if (process.env.NODE_ENV !== 'test' || !process.env.SQLITE_PATH) throw new Error('Run with the isolated test setup.');
const operation = randomUUID();
const otherOperation = randomUUID();
const scope = createHash('sha256').update(currentVolumeRoots().hostDataRoot).digest('hex').slice(0, 24);
const image = 'stackport:ci';
const source = path.join(path.dirname(process.env.SQLITE_PATH), 'source');
const staged = path.join(path.dirname(source), 'staged');
const archive = path.join(path.dirname(source), 'copy.tar');
const operationLabel = 'com.stackport.backup-helper.operation';
const scopeLabel = 'com.stackport.backup-helper.installation';
const owned = 'stackport-backup-helper-' + randomUUID();
const other = 'stackport-backup-helper-' + randomUUID();
const unrelated = 'stackport-backup-helper-' + randomUUID();

function docker(args, allowFailure = false) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 15000 });
  if (!allowFailure && result.status !== 0) throw new Error(result.stderr || String(result.error));
  return result.stdout.trim();
}
function list(owner) {
  return docker(['ps', '-a', '--filter', `label=${scopeLabel}=${scope}`, '--filter', `label=${operationLabel}=${owner}`, '--format', '{{.Names}}']);
}
function leftover(name, installation, owner) {
  docker(['run', '-d', '--pull=never', '--name', name, '--label', `${scopeLabel}=${installation}`,
    '--label', `${operationLabel}=${owner}`, '--network', 'none', '--entrypoint', 'sleep', image, '120']);
}

async function main() {
  fs.mkdirSync(source);
  fs.mkdirSync(staged);
  fs.writeFileSync(path.join(source, 'fixture'), Buffer.alloc(65536));
  const volume = { kind: 'bind', hostPath: source };
  const engine = new DockerVolumeEngine(image, operation);
  try {
    await assert.rejects(new DockerVolumeEngine(image, operation, 1).exportTar(volume, archive), /timed out/);
    assert.equal(list(operation), '', 'timeout removes the daemon-side helper');
    await assert.rejects(engine.exportTar(volume, archive, () => { throw new Error('disk guard fixture'); }), /disk guard fixture/);
    assert.equal(list(operation), '', 'blocked output removes the daemon-side helper');
    await engine.exportTar(volume, archive);
    await assert.rejects(engine.stagedTreeDigest({ kind: 'bind', hostPath: staged }, archive, () => {
      throw new Error('interrupted extraction fixture');
    }), /interrupted extraction fixture/);
    assert.equal(list(operation), '', 'an interrupted input stream leaves no daemon-side helper');

    leftover(owned, scope, operation);
    leftover(other, scope, otherOperation);
    leftover(unrelated, 'unrelated-test-installation', operation);
    await reconcileBackupHelpers(operation);
    assert.equal(list(operation), '');
    assert.equal(list(otherOperation), other, 'a different operation is left running');
    await reconcileBackupHelpers();
    assert.equal(list(otherOperation), '', 'a fresh startup removes abandoned helpers from this installation');
    assert.equal(docker(['inspect', '--format', '{{.State.Running}}', unrelated]), 'true');
    console.log('Docker helper timeout, write guard, interrupted extraction and scoped restart cleanup passed.');
  } finally {
    for (const name of [owned, other, unrelated]) docker(['rm', '-f', name], true);
    await reconcileBackupHelpers(operation);
    await reconcileBackupHelpers(otherOperation);
    // A root helper can leave a verification directory with ownership the test runner cannot remove.
    await engine.remove({ kind: 'bind', hostPath: staged });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
