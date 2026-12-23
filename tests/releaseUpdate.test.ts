import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { canDowngradeTo, compareTags } from "../src/modules/maintenance/releaseCatalog";

const root = path.resolve(__dirname, "..");

test("the host pins the requested release and refuses it if withdrawn during staging", { skip: process.platform === "win32" }, () => {
  const fixture = String.raw`
set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export APP_DIR="$work/app" ETC_DIR="$work/etc" VAR_DIR="$work/var"
source "$1"
catalog_script="$2"
git init --quiet --bare --initial-branch=stable "$work/origin.git"
git clone --quiet "file://$work/origin.git" "$APP_DIR"
cd "$APP_DIR"
git -c user.name=Fixture -c user.email=fixture@example.test commit --quiet -m base --allow-empty
base="$(git rev-parse HEAD)"
git -c user.name=Fixture -c user.email=fixture@example.test commit --quiet -m first --allow-empty
first="$(git rev-parse HEAD)"
git tag v1.8.0
git -c user.name=Fixture -c user.email=fixture@example.test commit --quiet -m newer --allow-empty
next="$(git rev-parse HEAD)"
git tag v1.8.1
git push --quiet origin stable --tags
bash "$catalog_script" publish v1.8.0 "$first" 2026-12-09
bash "$catalog_script" publish v1.8.1 "$next" 2026-12-10
git checkout --quiet "$base"
print_network_headroom() { :; }
cleanup_staging() { :; }
WITHDRAW=no
stage_update() {
  echo "$1" > "$work/staged"
  if [[ "$WITHDRAW" == yes ]]; then bash "$catalog_script" withdraw v1.8.0; fi
  STAGED_IMAGE=dummy
}
create_update_backup() { echo "$2" > "$work/backup"; }
running_image_id() { :; }
swap_to_image() { :; }
verify_running_version() { :; }
install() { :; }
ensure_power_units() { :; }
prune_staged_images() { :; }

if update_stackport --version v1.8.0 --expected-sha="$next"; then exit 10; fi
[[ ! -f "$work/staged" ]]
WITHDRAW=yes
if update_stackport --version v1.8.0 --expected-sha="$first"; then exit 11; fi
[[ "$(cat "$work/staged")" == "$first" && ! -f "$work/backup" && "$(git rev-parse HEAD)" == "$base" ]]
if bash "$catalog_script" publish v1.8.0 "$first" 2026-12-09; then exit 12; fi
WITHDRAW=no
update_stackport
[[ "$(cat "$work/backup")" == "$next" && "$(git rev-parse HEAD)" == "$next" ]]
echo "selected, withdrawn, and recommended targets verified"
`;
  const output = execFileSync("bash", ["-c", fixture, "fixture", path.join(root, "stackport.sh"),
    path.join(root, "scripts/ci/release-catalog.sh")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(output, /selected, withdrawn, and recommended targets verified/);
});

test("the installer skips withdrawn releases and preserves the checkout if no forward release is available", { skip: process.platform === "win32" }, () => {
  const fixture = String.raw`
set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export APP_DIR="$work/app" ETC_DIR="$work/etc" VAR_DIR="$work/var"
export STACKPORT_REPO="file://$work/origin.git" STACKPORT_BRANCH=stable
source "$1"
catalog_script="$2"
git init --quiet --bare --initial-branch=stable "$work/origin.git"
git clone --quiet "$STACKPORT_REPO" "$work/source"
cd "$work/source"
git config user.name Fixture
git config user.email fixture@example.test
echo available > marker
git add marker
git commit --quiet -m first
first="$(git rev-parse HEAD)"
git tag v1.8.0
echo withdrawn > marker
git commit --quiet -am second
next="$(git rev-parse HEAD)"
git tag v1.8.1
git push --quiet origin stable --tags

pull_stackport
[[ "$(git -C "$APP_DIR" branch --show-current)" == stable ]]
[[ "$(cat "$APP_DIR/marker")" == withdrawn ]]
bash "$catalog_script" publish v1.8.0 "$first" 2026-12-09
bash "$catalog_script" publish v1.8.1 "$next" 2026-12-10
bash "$catalog_script" withdraw v1.8.1
if pull_stackport; then exit 10; fi
[[ "$(git -C "$APP_DIR" rev-parse HEAD)" == "$next" ]]
APP_DIR="$work/catalog-install"
pull_stackport
[[ "$(git -C "$APP_DIR" rev-parse HEAD)" == "$first" ]]
[[ "$(cat "$APP_DIR/marker")" == available ]]

bash "$catalog_script" withdraw v1.8.0
APP_DIR="$work/refused-install"
if pull_stackport; then exit 11; fi
[[ ! -e "$APP_DIR/marker" ]]
echo "installer release selection verified"
`;
  const output = execFileSync("bash", ["-c", fixture, "fixture", path.join(root, "stackport.sh"),
    path.join(root, "scripts/ci/release-catalog.sh")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(output, /installer release selection verified/);
});

test("release planning pins the merged version and corrects a PR that missed a breaking change", { skip: process.platform === "win32" }, () => {
  const fixture = String.raw`
set -euo pipefail
root="$1"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git init --quiet --bare --initial-branch=main "$work/origin.git"
git clone --quiet "file://$work/origin.git" "$work/source"
cd "$work/source"
mkdir -p scripts client/public "$work/bin"
cp "$root"/package.json "$root"/package-lock.json "$root"/build-info.json .
cp "$root"/client/package.json "$root"/client/package-lock.json "$root"/client/build-info.json client/
cp "$root"/client/public/version.json client/public/
cp "$root"/scripts/set-release-version.cjs scripts/
node scripts/set-release-version.cjs 1.8.0
git -c user.name=Fixture -c user.email=fixture@example.test add .
git -c user.name=Fixture -c user.email=fixture@example.test commit --quiet -m baseline
base="$(git rev-parse HEAD)"
git -c user.name=Fixture -c user.email=fixture@example.test commit --quiet --allow-empty -m 'feat: show the new dashboard'
git push --quiet origin main
cat > "$work/bin/gh" <<'GH'
#!/bin/sh
case "$1 $2" in
  'pr list') ;;
  'pr create') printf '%s\n' "$*" > "$FIXTURE_RESULT" ;;
  *) exit 1 ;;
esac
GH
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" FIXTURE_RESULT="$work/pr"
bash "$root/scripts/ci/prepare-release.sh" "$base"
[[ "$(node -p "require('./package.json').version")" == 1.9.0 ]]
[[ "$(node -p "require('./client/public/version.json').version")" == 1.9.0 ]]
[[ "$(git branch --show-current)" == release/next ]]
grep -q -- '--title Release v1.9.0' "$work/pr"

git config user.name Fixture
git config user.email fixture@example.test
git switch --quiet main
before_merge="$(git rev-parse HEAD)"
git merge --quiet --no-ff release/next -m 'Merge generated release PR'
merge="$(git rev-parse HEAD)"
git commit --quiet --allow-empty -m 'feat!: a breaking change after the release merge'
plan="$(bash "$root/scripts/ci/plan-release.sh" "$base")"
grep -Fxq "candidate=$merge" <<< "$plan"
grep -Fxq 'release=true' <<< "$plan"

git switch --quiet -c late-main "$before_merge"
git commit --quiet --allow-empty -m 'feat!: change the dashboard contract'
git merge --quiet --no-ff release/next -m 'Merge outdated release PR'
plan="$(bash "$root/scripts/ci/plan-release.sh" "$base")"
grep -Fxq 'prepare=true' <<< "$plan"
if grep -Eq '^(candidate=|release=true)' <<< "$plan"; then exit 10; fi
git push --quiet origin HEAD:refs/heads/main
git clone --quiet "file://$work/origin.git" "$work/recovery"
cd "$work/recovery"
bash "$root/scripts/ci/prepare-release.sh" "$base"
[[ "$(node -p "require('./package.json').version")" == 2.0.0 ]]
grep -q -- '--title Release v2.0.0' "$work/pr"
git switch --quiet --detach origin/main
git branch -D release/next
bash "$root/scripts/ci/prepare-release.sh" "$base" 3.29
[[ "$(node -p "require('./package.json').version")" == 3.29.0 ]]
grep -q -- '--title Release v3.29.0' "$work/pr"

git switch --quiet --detach origin/main
git config user.name Fixture
git config user.email fixture@example.test
git commit --quiet --allow-empty -m 'fix: include a later patch'
git push --quiet origin HEAD:refs/heads/main
# Use a fresh checkout just as the next workflow run does.
git clone --quiet "file://$work/origin.git" "$work/requested"
cd "$work/requested"
bash "$root/scripts/ci/prepare-release.sh" "$base"
[[ "$(node -p "require('./package.json').version")" == 3.29.0 ]]
echo "release planning verified"
`;
  const output = execFileSync("bash", ["-c", fixture, "fixture", root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(output, /release planning verified/);
});

test("downgrade targets start at v1.12.0 and compare tags numerically", () => {
  assert.equal(canDowngradeTo("v1.12.0"), true);
  assert.equal(canDowngradeTo("v1.12.1"), true);
  assert.equal(canDowngradeTo("v1.100.0"), true);
  assert.equal(canDowngradeTo("v1.11.0"), false);
  assert.equal(canDowngradeTo("v1.9.9"), false);
  assert.ok(compareTags("v1.10.0", "v1.9.0") > 0);
});

test("the host installs an older release only with --allow-downgrade, never below v1.12.0", { skip: process.platform === "win32" }, () => {
  const fixture = String.raw`
set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export APP_DIR="$work/app" ETC_DIR="$work/etc" VAR_DIR="$work/var"
source "$1"
catalog_script="$2"
git init --quiet --bare --initial-branch=stable "$work/origin.git"
git clone --quiet "file://$work/origin.git" "$APP_DIR"
cd "$APP_DIR"
c() { git -c user.name=Fixture -c user.email=fixture@example.test commit --quiet --allow-empty -m "$1"; git rev-parse HEAD; }
old="$(c old)"; git tag v1.11.0
mid="$(c mid)"; git tag v1.12.0
top="$(c top)"; git tag v1.12.1
git push --quiet origin stable --tags
bash "$catalog_script" publish v1.11.0 "$old" 2026-12-01
bash "$catalog_script" publish v1.12.0 "$mid" 2026-12-02
bash "$catalog_script" publish v1.12.1 "$top" 2026-12-03
print_network_headroom() { :; }
cleanup_staging() { :; }
stage_update() { echo "$1" > "$work/staged"; STAGED_IMAGE=dummy; }
create_update_backup() { echo "$2" > "$work/backup"; }
running_image_id() { :; }
swap_to_image() { :; }
verify_running_version() { :; }
install() { :; }
ensure_power_units() { :; }
prune_staged_images() { :; }

# Without the flag a backwards step is refused, and the checkout stays put.
if update_stackport --version v1.12.0; then exit 10; fi
[[ "$(git rev-parse HEAD)" == "$top" && ! -f "$work/staged" ]]
# Below the floor is refused even with the flag: those releases cannot read the migrated database.
if update_stackport --version v1.11.0 --allow-downgrade; then exit 11; fi
[[ "$(git rev-parse HEAD)" == "$top" && ! -f "$work/staged" ]]
# The same release is not a downgrade, and a newer one is not either.
if update_stackport --version v1.12.1 --allow-downgrade; then exit 12; fi
# The flag alone, without a version, is refused.
if update_stackport --allow-downgrade; then exit 13; fi
# A release at or above the floor installs, with a backup first.
update_stackport --version v1.12.0 --allow-downgrade
[[ "$(cat "$work/backup")" == "$mid" && "$(git rev-parse HEAD)" == "$mid" ]]
# And going forward again still works as before.
update_stackport --version v1.12.1
[[ "$(git rev-parse HEAD)" == "$top" ]]
echo "downgrade rules verified"
`;
  const output = execFileSync("bash", ["-c", fixture, "fixture", path.join(root, "stackport.sh"),
    path.join(root, "scripts/ci/release-catalog.sh")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(output, /downgrade rules verified/);
});
