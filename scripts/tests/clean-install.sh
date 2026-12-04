#!/usr/bin/env bash
# Run only inside the disposable Docker-in-Docker container from test-clean-install.ps1.
set -euo pipefail
[[ "${STACKPORT_REGRESSION:-}" == 1 && -f /fixture/stackport.sh ]] || { echo 'Use scripts/test-clean-install.ps1'; exit 1; }
apk add --no-cache bash curl git openssl coreutils jq >/dev/null
for _ in {1..30}; do docker info >/dev/null 2>&1 && break; sleep 1; done
docker load -i /image.tar >/dev/null
rm /image.tar
git config --global user.email regression@example.test
git config --global user.name Regression
printf 'FROM stackport-regression:local\n' > /fixture/Dockerfile
git -C /fixture init -b main >/dev/null
git -C /fixture add .
git -C /fixture commit -qm fixture
mkdir -p /fake-certbot
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=Stackport-Test-CA -keyout /fake-certbot/ca.key -out /fake-certbot/ca.crt >/dev/null 2>&1
export CURL_CA_BUNDLE=/fake-certbot/ca.crt
cat > /fake-certbot/Dockerfile <<'EOF'
FROM alpine:3.22
RUN apk add --no-cache openssl curl
COPY . /test
ENTRYPOINT ["sh", "/test/certbot.sh"]
EOF
# This substitutes the CA only. Real containers, root-only certificate directories,
# challenge files, HTTP routes, HTTPS, app DB and installer lifecycle are exercised.
cat > /fake-certbot/certbot.sh <<'EOF'
set -eu
[ "${1:-}" != --version ] || { echo 'certbot regression'; exit 0; }
if [ "${1:-}" = renew ]; then
  [ -f /etc/letsencrypt/rotate-project ] || { echo 'renewal sweep regression'; exit 0; }
  lineage=$(cat /etc/letsencrypt/rotate-project)
  rm /etc/letsencrypt/rotate-project
  set -- certonly --cert-name "$lineage" -d mail.install.test -w /var/www/certbot
fi
if [ "${1:-}" = delete ]; then
  [ "$2" = --cert-name ]
  case "$3" in stackport-project-*) rm -r "/etc/letsencrypt/live/$3" "/etc/letsencrypt/archive/$3"; exit 0;; esac
  exit 1
fi
if [ -f /etc/letsencrypt/fail-once ]; then rm /etc/letsencrypt/fail-once; echo 'simulated CA outage' >&2; exit 1; fi
domains=''; webroot=''; lineage=''
while [ $# -gt 0 ]; do
  case "$1" in -d) domains="$domains $2"; shift;; -w) webroot="$2"; shift;; --cert-name) lineage="$2"; shift;; esac
  shift
done
set -- $domains
domain="$1"
lineage="${lineage:-$domain}"
mkdir -p "$webroot/.well-known/acme-challenge"
echo verified > "$webroot/.well-known/acme-challenge/regression"
gateway=$(ip route | awk '/default/ {print $3}')
san=''
for name in $domains; do
  test "$(curl -fsS -H "Host: $name" "http://$gateway/.well-known/acme-challenge/regression")" = verified
  san="${san:+$san,}DNS:$name"
done
mkdir -p "/etc/letsencrypt/archive/$lineage" "/etc/letsencrypt/live/$lineage"
chmod 700 /etc/letsencrypt/live /etc/letsencrypt/archive
generation=1
[ ! -f "/etc/letsencrypt/archive/$lineage/fullchain1.pem" ] || generation=2
openssl req -newkey rsa:2048 -nodes -subj "/CN=$domain" -keyout "/etc/letsencrypt/archive/$lineage/privkey$generation.pem" -out /tmp/request >/dev/null 2>&1
printf 'subjectAltName=%s\n' "$san" > /tmp/extensions
openssl x509 -req -in /tmp/request -CA /test/ca.crt -CAkey /test/ca.key -CAcreateserial -days 1 -extfile /tmp/extensions -out "/etc/letsencrypt/archive/$lineage/fullchain$generation.pem" >/dev/null 2>&1
chmod 600 "/etc/letsencrypt/archive/$lineage/privkey$generation.pem"
ln -sf "../../archive/$lineage/fullchain$generation.pem" "/etc/letsencrypt/live/$lineage/fullchain.pem"
ln -sf "../../archive/$lineage/privkey$generation.pem" "/etc/letsencrypt/live/$lineage/privkey.pem"
EOF
docker build -q -t certbot/certbot /fake-certbot >/dev/null
export STACKPORT_REPO=/fixture STACKPORT_INGRESS_ATTEMPTS=15 STACKPORT_BRANCH=main
bash -n /fixture/stackport.sh
if grep -q "ufw allow 8883/tcp" /fixture/stackport.sh; then
  echo 'FAIL: clean install still opens 8883 unconditionally'; exit 1
fi
mkdir -p /etc/letsencrypt
touch /etc/letsencrypt/fail-once
if bash /fixture/stackport.sh install --domain=sp.install.test --email=regression@example.test --yes > /first-install.log 2>&1; then
  echo 'FAIL: installer accepted failed HTTPS'; exit 1
fi
grep -q 'HTTPS is not ready' /first-install.log
secrets_before=$(sha256sum /etc/stackport/secrets.env | cut -d' ' -f1)
bash /fixture/stackport.sh install --yes > /retry-install.log 2>&1
test "$secrets_before" = "$(sha256sum /etc/stackport/secrets.env | cut -d' ' -f1)"
curl -fsS --resolve sp.install.test:443:127.0.0.1 https://sp.install.test/health >/dev/null
echo 'PASS: failed HTTPS blocks install; rerun retries setup without changing secrets'

# A workload verifies the ingress TLS name with the test CA. A separate fixture
# on the management network proves direct cross-container plaintext is rejected.
SP_STATUS_TOKEN=$(docker exec --user node -w /app stackport node -e '
  require("./dist/config/database").initializeDatabase();
  require("./dist/modules/status/settings").setStatusStreamEnabled(true);
  console.log(require("./dist/modules/identity/apiTokens").createApiToken({ name: "ingress-regression", scope: "status" }).token);')
export SP_STATUS_TOKEN
nginx_private_ip=$(docker inspect --format '{{(index .NetworkSettings.Networks "stackport-proxy").IPAddress}}' stackport-nginx)
docker run --rm --network stackport-proxy --add-host "sp.install.test:$nginx_private_ip" -e SP_STATUS_TOKEN \
  -v /fixture/status-ingress.cjs:/status-ingress.cjs:ro -v /fake-certbot/ca.crt:/test-ca.crt:ro \
  --entrypoint node stackport-regression:local /status-ingress.cjs
docker run --rm --network stackport_default -e SP_STATUS_TOKEN \
  -v /fixture/status-ingress.cjs:/status-ingress.cjs:ro --entrypoint node stackport-regression:local /status-ingress.cjs --cleartext
echo 'PASS: private Nginx WSS accepts verified TLS and cross-container plaintext is rejected'

push_identity() {
  docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); console.log(require("./dist/modules/notifications/push/transport").getPushConfig().vapidPublicKey)'
}
push_identity_before=$(push_identity)
[[ ${#push_identity_before} == 87 ]]
# Hold a synthetic lease for this lifecycle-only check. Push stays disabled so
# the disposable regression never contacts a real browser push provider.
docker exec --user node -w /app stackport node -e '
  const db=require("./dist/config/database").initializeDatabase();
  db.transaction(()=>{
    db.prepare("UPDATE push_config SET enabled=1 WHERE id=1").run();
    db.prepare("INSERT INTO push_subscriptions (endpoint,p256dh,auth,label) VALUES (?,?,?,?)").run("https://fcm.googleapis.com/lifecycle-test","fixture","fixture","Lifecycle fixture");
    const now=Date.now();
    require("./dist/modules/notifications/push/outbox").enqueuePushEventTx(db,{eventKey:"system_update_failed:lifecycle:failed",type:"system_update_failed",severity:"error",title:"Lifecycle fixture",body:"Open Stackport for details.",url:"/settings/general",createdAt:new Date(now).toISOString()},now);
    db.prepare("UPDATE push_deliveries SET status=?, attempts=1, lease_token=?, lease_until_ms=? WHERE event_id=(SELECT id FROM push_events WHERE event_key=?)").run("leased","held-lifecycle-lease",now+3600000,"system_update_failed:lifecycle:failed");
    db.prepare("UPDATE push_config SET enabled=0 WHERE id=1").run();
  })();'
assert_push_queue() {
  docker exec --user node -w /app stackport node -e 'const a=require("assert");const db=require("./dist/config/database").initializeDatabase();const e=db.prepare("SELECT id FROM push_events WHERE event_key=?").get("system_update_failed:lifecycle:failed");a(e);a(db.prepare("SELECT id FROM push_deliveries WHERE event_id=?").get(e.id));'
}
assert_push_queue
stackport repair > /repair.log 2>&1
[[ "$(push_identity)" == "$push_identity_before" ]]
assert_push_queue
echo 'PASS: fresh install generates a persistent push identity and repair preserves it'
docker exec --user node -w /app stackport node -e 'const assert=require("assert"); require("./dist/config/database").initializeDatabase(); const n=require("./dist/modules/ingress/nginx/configWriter"); assert.equal(n.getNginxRuntime(),"container"); assert.equal(n.getNginxAppConfig().useSsl,true); require("./dist/modules/ingress/certificates/operations").getCertbotStatus().then(s=>{assert(s.available);assert(s.emailConfigured);assert(s.entries.find(e=>e.domain==="sp.install.test").hasCertificate);console.log("PASS: container status and certificate detection work as node")}).catch(e=>{console.error(e);process.exit(1)});'
mkdir -p /var/lib/stackport/data/repos/1-regression
cat > /var/lib/stackport/data/repos/1-regression/compose.yml <<'EOF'
services:
  web:
    image: nginx:1.30.7-alpine
    expose: ["80"]
    cap_drop: [NET_RAW]
  mqtt:
    image: alpine/socat:1.8.0.3
    command: ["-d", "-d", "TCP-LISTEN:8883,fork,reuseaddr", "EXEC:/bin/cat"]
    expose: ["8883"]
    cap_drop: [NET_RAW]
  proxy-test:
    image: stackport-regression:local
    entrypoint: ["node", "-e"]
    user: "1000:1000"
    cap_drop: [ALL]
    healthcheck: {disable: true}
    expose: ["1025"]
    command:
      - |
        const net = require('net'), os = require('os');
        net.createServer(socket => {
          const local = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && i.address.startsWith('10.212.'));
          const octets = local?.address.split('.') ?? [];
          const trusted = [...octets.slice(0, 3), (Number(octets[3]) & 224) + 16].join('.');
          if (socket.remoteAddress !== '::ffff:' + trusted) { socket.end(); return; }
          let bytes = Buffer.alloc(0);
          socket.on('data', data => {
            bytes = Buffer.concat([bytes, data]);
            if (bytes.subarray(0, 6).equals(Buffer.from('PROXY '))) {
              const end = bytes.indexOf('\r\n');
              if (end !== -1) socket.end(bytes.subarray(0, end));
            } else if (bytes.length >= 28) {
              if (bytes.subarray(0, 12).toString('hex') === '0d0a0d0a000d0a515549540a') socket.end('PROXY v2 ' + Array.from(bytes.subarray(16, 20)).join('.'));
              else socket.end();
            }
          });
        }).listen(1025);
EOF
docker compose -p 1-regression -f /var/lib/stackport/data/repos/1-regression/compose.yml up -d >/dev/null
docker exec 1-regression-web-1 cp /usr/share/nginx/html/index.html /usr/share/nginx/html/traffic-regression
chown -R 1000:1000 /var/lib/stackport/data/repos
docker exec --user node -w /app stackport node /app/scripts/tests/project-regressions.cjs
tcp_token=$(docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); console.log(require("./dist/modules/identity/sessions").issueAuthToken("tcp-regression"));')
assert_telemetry() {
  local status_url=http://localhost:3000/api/peers/local-status
  local resources_url=http://localhost:3000/api/projects/1/resources
  local request_sent=0
  for _ in {1..24}; do
    if [[ "$request_sent" == 0 ]] && curl -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/traffic-regression >/dev/null 2>&1; then
      request_sent=1
    fi
    if curl -fsS -H "Authorization: Bearer $tcp_token" "$status_url" | jq -e '
      .stale == false and (.host.sampledAt != null) and (.telemetry.docker.error == null)
      and any(.projects[]; .id == 1 and .state == "ready" and .traffic.requests > 0)' >/dev/null \
      && curl -fsS -H "Authorization: Bearer $tcp_token" "$resources_url" | jq -e '.latest.sampledAt != null and (.history | length) > 0' >/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}
assert_telemetry
echo 'PASS: signed-in status collects host, Docker, project resources and request telemetry'
if [[ -f /bridge.tar ]]; then
  docker load -i /bridge.tar >/dev/null
  nginx_private_ip=$(docker inspect --format '{{(index .NetworkSettings.Networks "stackport-proxy").IPAddress}}' stackport-nginx)
  bash /fixture/status-bridge.sh "$nginx_private_ip"
fi
unset SP_STATUS_TOKEN
tcp_payload='{"publicPort":18883,"service":"mqtt","containerPort":8883}'
curl -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null
curl -fsS -H "Authorization: Bearer $tcp_token" -H 'Content-Type: application/json' -d "$tcp_payload" http://localhost:3000/api/projects/1/tcp-exposures > /tcp-exposure.json
tcp_exposure_id=$(jq -r .id /tcp-exposure.json)
[[ "$tcp_exposure_id" =~ ^[0-9]+$ ]]
[[ "$(printf 'mqtt-regression\n' | nc -w 3 127.0.0.1 18883)" == mqtt-regression ]]
conflict_status=$(curl -sS -o /tcp-conflict.json -w '%{http_code}' -H "Authorization: Bearer $tcp_token" -H 'Content-Type: application/json' -d "$tcp_payload" http://localhost:3000/api/projects/1/tcp-exposures)
[[ "$conflict_status" == 409 ]] || { cat /tcp-conflict.json; exit 1; }
[[ "$(printf 'mqtt-after-conflict\n' | nc -w 3 127.0.0.1 18883)" == mqtt-after-conflict ]]
tcp_proxy_before=$(docker inspect "stackport-tcp-$tcp_exposure_id" --format '{{.Id}}')
docker restart stackport >/dev/null
sleep 5
assert_telemetry
[[ "$(docker inspect "stackport-tcp-$tcp_exposure_id" --format '{{.Id}}')" == "$tcp_proxy_before" ]]
[[ "$(printf 'mqtt-after-restart\n' | nc -w 3 127.0.0.1 18883)" == mqtt-after-restart ]]
curl -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null
curl -fsS -H "Authorization: Bearer $tcp_token" -X DELETE "http://localhost:3000/api/projects/1/tcp-exposures/$tcp_exposure_id" >/dev/null
if docker inspect "stackport-tcp-$tcp_exposure_id" >/dev/null 2>&1; then echo 'FAIL: deleted TCP proxy still exists'; exit 1; fi
if printf 'removed\n' | nc -w 1 127.0.0.1 18883 >/dev/null 2>&1; then echo 'FAIL: deleted TCP port is still reachable'; exit 1; fi
echo 'PASS: MQTT-shaped TCP exposure, conflict isolation, restart reconciliation, portal continuity, and deletion'
project_api() {
  curl --fail-with-body -sS -H "Authorization: Bearer $tcp_token" -H 'Content-Type: application/json' "$@"
}
project_url=http://localhost:3000/api/projects/1
project_api -X PUT -d '{"enabled":true}' "$project_url/ingress-isolation" | jq -e '.ok and .isolated'
docker run --rm -d --name stackport-unowned-peer --network stackport-iso-1 --cap-drop ALL --entrypoint sleep alpine/socat:1.8.0.3 60 >/dev/null
foreign_status=$(curl -sS -o /foreign-peer.json -w '%{http_code}' -H "Authorization: Bearer $tcp_token" -H 'Content-Type: application/json' \
  -d '{"publicPort":18884,"service":"proxy-test","containerPort":1025,"proxyProtocol":"v1"}' "$project_url/tcp-exposures")
docker rm -f stackport-unowned-peer >/dev/null
[[ "$foreign_status" == 409 ]] || { cat /foreign-peer.json; exit 1; }
jq -e '.error | contains("does not belong")' /foreign-peer.json
project_api -d '{"publicPort":18884,"service":"proxy-test","containerPort":1025,"proxyProtocol":"v1"}' "$project_url/tcp-exposures" > /proxy.json
proxy_id=$(jq -er '.id' /proxy.json)
proxy_ip=$(jq -er '.proxyAddress' /proxy.json)
jq -e '.backendTrust == "unverified"' /proxy.json
for _ in {1..15}; do
  response=$(printf 'PROXY TCP4 198.51.100.50 198.51.100.51 12345 25\r\n' | nc -w 1 127.0.0.1 18884 || true)
  [[ "$response" == 'PROXY TCP4 '* ]] && break
  sleep 1
done
[[ "$response" == 'PROXY TCP4 '* && "$response" != *198.51.100.50* ]]
[[ -z "$(printf 'PROXY TCP4 198.51.100.50 198.51.100.51 12345 25\r\n' | docker exec -i 1-regression-web-1 nc -w 2 iso1-proxy-test 1025)" ]]
backend_ip=$(docker inspect 1-regression-proxy-test-1 --format '{{(index .NetworkSettings.Networks "stackport-iso-1").IPAddress}}')
if docker run --rm --network stackport-proxy --entrypoint node stackport-regression:local -e '
  const socket = require("net").connect(1025, process.argv[1]);
  socket.setTimeout(1500, () => process.exit(1));
  socket.once("connect", () => process.exit(0));
  socket.once("error", () => process.exit(1));
' "$backend_ip"; then
  echo 'FAIL: a peer on shared ingress reached the isolated backend directly'; exit 1
fi
if docker run --rm --network stackport-iso-1 --ip "$proxy_ip" --entrypoint true alpine/socat:1.8.0.3 2>/dev/null; then
  echo 'FAIL: another container claimed the active proxy address'; exit 1
fi
project_api -X PATCH -d '{"proxyProtocol":"v2"}' "$project_url/tcp-exposures/$proxy_id" | jq -e --arg address "$proxy_ip" '.proxyAddress == $address'
for _ in {1..15}; do
  response=$(printf 'PROXY TCP4 198.51.100.50 198.51.100.51 12345 25\r\n' | nc -w 1 127.0.0.1 18884 || true)
  [[ "$response" == 'PROXY v2 '* ]] && break
  sleep 1
done
[[ "$response" == 'PROXY v2 '* && "$response" != *198.51.100.50* ]]
docker rm -f "stackport-tcp-$proxy_id" >/dev/null
docker restart stackport >/dev/null
for _ in {1..20}; do
  actual_ip=$(docker inspect "stackport-tcp-$proxy_id" --format '{{(index .NetworkSettings.Networks "stackport-iso-1").IPAddress}}' 2>/dev/null || true)
  [[ "$actual_ip" == "$proxy_ip" ]] && break
  sleep 1
done
[[ "$actual_ip" == "$proxy_ip" ]]
project_api -X DELETE "$project_url/tcp-exposures/$proxy_id" >/dev/null
project_api -X PUT -d '{"enabled":false}' "$project_url/ingress-isolation" | jq -e '.ok and (.isolated == false)'
if docker network inspect stackport-iso-1 >/dev/null 2>&1; then echo 'FAIL: a former TCP target kept the isolated network alive'; exit 1; fi
echo 'PASS: PROXY v1/v2, trusted backend fixture, and persistent address'

if ! project_api -d '{"hostname":"mail.install.test","consumers":[{"service":"proxy-test","target":"/run/tls/project","gid":1000}]}' "$project_url/certificates" > /certificate.json; then
  cat /certificate.json
  exit 1
fi
certificate_id=$(jq -er '.id' /certificate.json)
for _ in {1..20}; do
  project_api "$project_url/certificates" > /certificates.json
  jq -e '.[0].published' /certificates.json >/dev/null && break
  sleep 1
done
jq -e '.[0].published' /certificates.json || { jq 'map({issueError,deliveryError})' /certificates.json; exit 1; }
docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); require("./dist/modules/deployments/operations").recreateProject(1).then(result => { if (!result.ok) { console.error(result.output); process.exitCode=1; } });'
project_api "$project_url/certificates" | jq -e '.[0].mounted'
container=$(docker inspect 1-regression-proxy-test-1 --format '{{.Id}}')
docker exec "$container" test -r /run/tls/project/current/privkey.pem
docker exec "$container" test ! -d /etc/letsencrypt
lineage=$(docker exec --user node -w /app stackport node -e 'const db=require("./dist/config/database").initializeDatabase(); console.log(db.prepare("SELECT lineage FROM project_certificates").get().lineage);')
printf '%s' "$lineage" > /etc/letsencrypt/rotate-project
generation=$(docker exec "$container" readlink /run/tls/project/current)
docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); require("./dist/modules/ingress/certificates/renewal").certbotRenewalMonitor.check();'
[[ "$generation" != "$(docker exec "$container" readlink /run/tls/project/current)" ]]
docker exec "$container" node -e '
  const fs=require("fs"), crypto=require("crypto");
  const directory=fs.realpathSync("/run/tls/project/current");
  const cert=new crypto.X509Certificate(fs.readFileSync(directory + "/fullchain.pem"));
  if (!cert.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(directory + "/privkey.pem")))) process.exit(1);
'
project_api -X DELETE "$project_url/certificates/$certificate_id" >/dev/null
docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); require("./dist/modules/deployments/operations").recreateProject(1).then(result => { if (!result.ok) { console.error(result.output); process.exitCode=1; } });'
project_api "$project_url/certificates" | jq -e 'length == 0'
echo 'PASS: certificate-only issuance, read-only project mount, rotation without recreation, and removal'
docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); const assert=require("assert"); const n=require("./dist/modules/ingress/nginx/configWriter"); (async()=>{const before=(await n.getNginxLayerStatus()).lastOperation.restartCount; await require("./dist/modules/ingress/certificates/renewal").certbotRenewalMonitor.check(); const after=(await n.getNginxLayerStatus()).lastOperation.restartCount; assert(after>before,"successful renewal must reload nginx"); console.log("PASS: automatic renewal reloads nginx even with a legacy host setting")})().catch(e=>{console.error(e);process.exit(1)});'
curl --retry 10 --retry-all-errors --retry-delay 1 -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null
curl -fsS -H 'Host: site.install.test' http://127.0.0.1/.well-known/acme-challenge/regression | grep -q verified
curl -fsS -H 'Host: www.site.install.test' http://127.0.0.1/.well-known/acme-challenge/regression | grep -q verified
docker restart stackport >/dev/null
sleep 5
curl -fsS --resolve sp.install.test:443:127.0.0.1 https://sp.install.test/health >/dev/null
echo 'PASS: project HTTPS and renewal challenges; Stackport HTTPS survives restart'
docker compose -p 1-regression -f /var/lib/stackport/data/repos/1-regression/compose.yml stop web >/dev/null
docker restart stackport-nginx >/dev/null
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve sp.install.test:443:127.0.0.1 https://sp.install.test/health >/dev/null
echo 'PASS: stopped workload cannot block nginx startup or admin HTTPS'
sed -i '/container_name: stackport-nginx/a\    environment:\n      - STACKPORT_TEST_MARKER=updated' /fixture/docker-compose.system.yml
sed -i '/container_name: stackport$/a\    environment:\n      - STACKPORT_TEST_APP_MARKER=updated' /fixture/docker-compose.system.yml
git -C /fixture add docker-compose.system.yml
git -C /fixture commit -qm 'system nginx change'
update_token=$(docker exec --user node -w /app stackport node -e 'require("./dist/config/database").initializeDatabase(); console.log(require("./dist/modules/identity/sessions").issueAuthToken("regression"));')
app_container=$(docker inspect stackport --format '{{.Id}}')
project_container=$(docker inspect 1-regression-web-1 --format '{{.Id}}')
start_ui_update() {
  if ! curl -fsS -H "Authorization: Bearer $update_token" -X POST http://localhost:3000/api/system/update > /job.json; then
    docker logs --tail 20 stackport
    exit 1
  fi
  update_job=$(jq -r .id /job.json)
  [[ "$update_job" != null ]]
}
wait_ui_update() {
  for _ in {1..180}; do
    if curl -fsS -H "Authorization: Bearer $update_token" http://localhost:3000/api/system/update/status > /job-status.json 2>/dev/null; then
      [[ "$(jq -r .id /job-status.json)" == "$update_job" ]] || { sleep 1; continue; }
      result=$(jq -r .status /job-status.json)
      if [[ "$result" != running ]]; then
        [[ "$result" == "$1" ]] || { cat /job-status.json; exit 1; }
        return
      fi
    fi
    sleep 1
  done
  echo 'FAIL: UI update did not finish'; exit 1
}
[[ "$(curl -sS -o /unauth.json -w '%{http_code}' -X POST http://localhost:3000/api/system/update)" == 401 ]]
[[ "$(curl -sS -o /unauth.json -w '%{http_code}' http://localhost:3000/api/system/update/status)" == 401 ]]
start_ui_update
status=$(curl -sS -o /duplicate.json -w '%{http_code}' -H "Authorization: Bearer $update_token" -X POST http://localhost:3000/api/system/update)
[[ "$status" == 409 ]] || { cat /duplicate.json; exit 1; }
wait_ui_update success
[[ "$(push_identity)" == "$push_identity_before" ]]
assert_push_queue
[[ "$(docker inspect stackport --format '{{.Id}}')" != "$app_container" ]]
[[ "$(docker inspect 1-regression-web-1 --format '{{.Id}}')" == "$project_container" ]]
[[ "$(jq -r .output /job-status.json)" == *'update complete'* ]]
echo 'PASS: UI pulls source and updates system stack; detached job survives app replacement; duplicate starts rejected'
start_ui_update
wait_ui_update success
[[ "$(jq -r .output /job-status.json)" == *'already up to date'* ]]
echo 'PASS: UI reports a no-change update from the job result'

docker inspect stackport-nginx --format '{{json .Config.Env}}' | grep -q STACKPORT_TEST_MARKER=updated
# Source-fetch failure must remain a failed job, even while the old app is healthy.
git -C /var/lib/stackport/app remote set-url origin /missing-regression-repository
start_ui_update
wait_ui_update failed
git -C /var/lib/stackport/app remote set-url origin /fixture
echo 'PASS: UI reports a source-fetch failure instead of old-app health success'
updated_nginx=$(docker inspect stackport-nginx --format '{{.Id}}')
stackport rollback > /rollback.log 2>&1
[[ "$(docker inspect stackport-nginx --format '{{.Id}}')" == "$updated_nginx" ]] || { echo 'FAIL: app rollback replaced the running nginx container'; exit 1; }
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve sp.install.test:443:127.0.0.1 https://sp.install.test/health >/dev/null
echo 'PASS: CLI rollback retains the running nginx container and preserves HTTPS'
[[ "$(push_identity)" == "$push_identity_before" ]]
assert_push_queue
# Force the target app to fail; the same CLI flow must restore the previous app.
previous_commit=$(git -C /var/lib/stackport/app rev-parse HEAD)
sed -i '/container_name: stackport$/a\    command: ["node", "-e", "process.exit(1)"]' /fixture/docker-compose.system.yml
git -C /fixture add docker-compose.system.yml
git -C /fixture commit -qm 'unhealthy target'
start_ui_update
wait_ui_update rolled-back
[[ "$(git -C /var/lib/stackport/app rev-parse HEAD)" == "$previous_commit" ]]
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve sp.install.test:443:127.0.0.1 https://sp.install.test/health >/dev/null
echo 'PASS: UI reports failed-health rollback and the previous app is restored'
[[ "$(push_identity)" == "$push_identity_before" ]]
echo 'PASS: update, rollback and restart preserve the push identity'
assert_push_queue
echo 'PASS: repair, container replacement and rollback preserve durable push event and delivery records'
# P5: Docker's address pool is a host-wide limit (about 31 networks by default). 1.3.0 created a network per
# project, ran out of it on a real server, and took routed projects down. Use the pool up completely, then update:
# routing must survive, because nothing in an update may need a new network.
docker compose -p 1-regression -f /var/lib/stackport/data/repos/1-regression/compose.yml start web >/dev/null
filled=0
while docker network create "pool-fill-$filled" >/dev/null 2>&1; do
  filled=$((filled + 1))
  [[ $filled -lt 100 ]] || { echo 'FAIL: could not use up the address pool'; exit 1; }
done
echo "address pool used up after $filled filler networks"
if docker network create pool-fill-extra >/dev/null 2>&1; then echo 'FAIL: the pool was not exhausted'; exit 1; fi
git -C /fixture revert --no-edit HEAD >/dev/null
start_ui_update
wait_ui_update success
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve sp.install.test:443:127.0.0.1 https://sp.install.test/health >/dev/null
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null
for _ in {1..30}; do
  [[ "$(curl -fsS -H "Authorization: Bearer $update_token" http://localhost:3000/api/projects/1/ingress-health | jq -r .status)" == ok ]] && break
  sleep 1
done
[[ "$(curl -fsS -H "Authorization: Bearer $update_token" http://localhost:3000/api/projects/1/ingress-health | jq -r .status)" == ok ]] || { echo 'FAIL: routing is not healthy after an update with the address pool used up'; exit 1; }
echo 'PASS: an update with Docker address pool used up keeps routing working (P5), and the routing probe agrees (P2)'
headroom_json=$(curl -fsS -H "Authorization: Bearer $update_token" http://localhost:3000/api/system/network-headroom)
echo "network headroom: $headroom_json"
[[ "$(jq -r .level <<< "$headroom_json")" == critical ]] || { echo 'FAIL: the API did not report the pool as critical'; exit 1; }
status_output=$(stackport status 2>&1 || true)
grep -q 'room for only' <<< "$status_output" || { echo 'FAIL: stackport status did not warn about the pool'; echo "$status_output"; exit 1; }
for _ in {1..20}; do docker logs stackport 2>&1 | grep -q 'address-pool slices used' && break; sleep 1; done
docker logs stackport 2>&1 | grep -q 'address-pool slices used' || { echo 'FAIL: the pool warning is not in docker logs'; docker logs --tail 30 stackport 2>&1; exit 1; }
echo 'PASS: the nearly-full pool is reported by the API, by stackport status, and in docker logs (P3, P4)'
# P7: a network of the project's own, with the Docker address pool already used up. The subnet comes from
# Stackport's own range, so none of the pool is needed.
api() { curl -fsS -H "Authorization: Bearer $update_token" -H 'Content-Type: application/json' "$@"; }
isolation=$(api -X PUT -d '{"enabled":true}' http://localhost:3000/api/projects/1/ingress-isolation)
echo "isolation result: $isolation"
[[ "$(jq -r .ok <<< "$isolation")" == true ]] || { echo 'FAIL: the project could not be isolated'; exit 1; }
[[ "$(docker network inspect stackport-iso-1 --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}')" == 10.212.0.32/27 ]] || { echo 'FAIL: the isolated network has the wrong subnet'; docker network inspect stackport-iso-1; exit 1; }
docker network inspect stackport-iso-1 --format '{{range .Containers}}{{.Name}} {{end}}' | grep -q stackport-nginx
docker network inspect stackport-iso-1 --format '{{range .Containers}}{{.Name}} {{end}}' | grep -q 1-regression-web-1
if docker network inspect stackport-proxy --format '{{range .Containers}}{{.Name}} {{end}}' | grep -q 1-regression-web-1; then echo 'FAIL: the service is still on the shared network'; exit 1; fi
docker exec stackport-nginx grep -q 'iso1-web' /etc/nginx/sites-available/default
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null
[[ "$(api http://localhost:3000/api/projects/1/ingress-health | jq -r '.status + " " + (.isolated|tostring)')" == 'ok true' ]]
echo 'PASS: a project on its own network, with the address pool used up: subnet from our range, off the shared network, routing ok (P7)'

# nginx recreated loses the networks it was connected to by hand: the weakness the 1.3.0 postmortem names.
docker rm -f stackport-nginx >/dev/null
stackport repair > /repair-isolated.log 2>&1
docker restart stackport >/dev/null
for _ in {1..40}; do
  curl -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null || { echo 'FAIL: routing did not come back after nginx was recreated'; docker logs --tail 40 stackport 2>&1; exit 1; }
docker network inspect stackport-iso-1 --format '{{range .Containers}}{{.Name}} {{end}}' | grep -q stackport-nginx
echo 'PASS: nginx recreated, Stackport restarted: the isolated route comes back by itself (P7)'

back=$(api -X PUT -d '{"enabled":false}' http://localhost:3000/api/projects/1/ingress-isolation)
[[ "$(jq -r .ok <<< "$back")" == true ]] || { echo "FAIL: could not switch back: $back"; exit 1; }
curl --retry 15 --retry-all-errors --retry-delay 1 -fsS --resolve site.install.test:443:127.0.0.1 https://site.install.test/ >/dev/null
docker network inspect stackport-proxy --format '{{range .Containers}}{{.Name}} {{end}}' | grep -q 1-regression-web-1
if docker network inspect stackport-iso-1 >/dev/null 2>&1; then echo 'FAIL: the isolated network was not removed'; exit 1; fi
echo 'PASS: switched back to the shared network and the isolated network is gone (P7)'
echo 'All clean-install regressions passed (test CA; no public ACME requests).'
