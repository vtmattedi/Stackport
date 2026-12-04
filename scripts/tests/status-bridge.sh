#!/usr/bin/env bash
# Invoked inside the disposable installer fixture with the bridge and broker images loaded.
set -euo pipefail
[[ "${STACKPORT_REGRESSION:-}" == 1 && -n "${SP_STATUS_TOKEN:-}" ]] || exit 1
nginx_ip=$1
instance=$(docker exec --user node -w /app stackport node -e '
  require("./dist/config/database").initializeDatabase();
  console.log(require("./dist/modules/status/settings").statusStreamInstanceId());')
prefix="stackport/$instance"
fixture=/bridge-fixture
mkdir -p "$fixture"
openssl req -newkey rsa:2048 -nodes -subj /CN=broker.install.test -keyout "$fixture/server.key" -out "$fixture/server.csr" >/dev/null 2>&1
printf 'subjectAltName=DNS:broker.install.test\n' > "$fixture/extensions"
openssl x509 -req -in "$fixture/server.csr" -CA /fake-certbot/ca.crt -CAkey /fake-certbot/ca.key -CAcreateserial \
  -days 1 -extfile "$fixture/extensions" -out "$fixture/server.crt" >/dev/null 2>&1
cp /fake-certbot/ca.crt "$fixture/ca.crt"
cat >"$fixture/mosquitto.conf" <<'EOF'
listener 8883
certfile /fixture/server.crt
keyfile /fixture/server.key
allow_anonymous false
password_file /fixture/passwords
acl_file /fixture/acl
log_type all
EOF
printf 'user bridge\ntopic write %s/#\nuser observer\ntopic read %s/#\n' "$prefix" "$prefix" > "$fixture/acl"
docker run --rm -v "$fixture:/fixture" --entrypoint sh eclipse-mosquitto:2 -c '
  set -e
  mosquitto_passwd -c -b /fixture/passwords bridge fixture-bridge
  mosquitto_passwd -b /fixture/passwords observer fixture-observer
  chown 1883:1883 /fixture/server.key /fixture/passwords
  chmod 600 /fixture/server.key /fixture/passwords'
docker network create --internal status-bridge-broker >/dev/null
trap 'docker rm -f status-test-bridge status-test-broker >/dev/null 2>&1 || true; docker network rm status-bridge-broker >/dev/null 2>&1 || true' EXIT
docker run -d --name status-test-broker --network status-bridge-broker --network-alias broker.install.test \
  -v "$fixture:/fixture:ro" eclipse-mosquitto:2 mosquitto -c /fixture/mosquitto.conf >/dev/null
docker run -d --name status-test-bridge --network stackport-proxy --add-host "sp.install.test:$nginx_ip" \
  -v "$fixture/ca.crt:/test-ca.crt:ro" -e NODE_EXTRA_CA_CERTS=/test-ca.crt \
  -e SP_STATUS_TOKEN -e "SP_INSTANCE=$instance" -e SP_WS_URL=wss://sp.install.test/status/ws \
  -e MQTT_URL=mqtts://broker.install.test:8883 -e MQTT_TLS_SERVERNAME=broker.install.test -e MQTT_CA_FILE=/test-ca.crt \
  -e MQTT_USERNAME=bridge -e MQTT_PASSWORD=fixture-bridge -e MQTT_CLIENT_ID=stackport-fixture \
  stackport-bridge-regression:local >/dev/null
docker network connect status-bridge-broker status-test-bridge

subscriber() {
  docker run --rm --network status-bridge-broker -v "$fixture/ca.crt:/test-ca.crt:ro" --entrypoint mosquitto_sub eclipse-mosquitto:2 \
    --cafile /test-ca.crt -h broker.install.test -p 8883 -q 1 -u observer -P fixture-observer -C 1 -W 3 -t "$prefix/$1"
}

await_status() {
  local expected=$1
  local deadline=$((SECONDS + 45))
  while ((SECONDS < deadline)); do
    if subscriber status 2>/dev/null | jq -e --arg state "$expected" '.state == $state' >/dev/null; then return; fi
    sleep 1
  done
  printf 'Expected retained status %s; subscriber reported:\n' "$expected" >&2
  subscriber status >&2 || true
  docker logs --tail 25 status-test-bridge >&2
  docker logs --tail 35 status-test-broker >&2
  return 1
}

await_status online
subscriber state/projects | jq -e 'any(.[]; .id == 1 and .state == "ready")' >/dev/null
docker stop stackport >/dev/null
await_status offline
subscriber state/projects | jq -e 'any(.[]; .id == 1 and .state == "ready")' >/dev/null
docker start stackport >/dev/null
await_status online
docker restart status-test-broker >/dev/null
await_status online
echo 'PASS: the bridge recovers verified WSS and MQTTS and keeps retained state through source loss'
