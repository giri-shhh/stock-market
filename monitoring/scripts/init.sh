#!/bin/sh
set -eu
umask 077
# A static probe also works in images without a shell.
cp /bin/busybox /probes/new
chmod 755 /probes/new
mv /probes/new /probes/busybox
chown 10001:10001 /tempo /loki

secret() {
  if [ -n "$2" ]; then
    printf '%s' "$2" > "$1.tmp"
  elif [ ! -s "$1" ]; then
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$1.tmp"
  else
    return 0
  fi
  chown "$3" "$1.tmp"
  mv "$1.tmp" "$1"
}
secret /grafana/password "$GF_SECURITY_ADMIN_PASSWORD" 472
secret /scrape/token "$MARKET_METRICS_TOKEN" 65534
echo "$MARKET_TARGET" | grep -Eq '^[a-zA-Z0-9._-]+:[0-9]{1,5}$' || exit 1
sed "s/host.docker.internal:9091/$MARKET_TARGET/g" /template.yml > /scrape/prometheus.yml
chown 65534 /scrape/prometheus.yml
if [ "$MONGO_CONFIGURED" = yes ]; then
  echo '[{"targets":["mongodb-exporter:9216"]}]' > /scrape/mongo.tmp
else
  echo '[]' > /scrape/mongo.tmp
fi
chown 65534 /scrape/mongo.tmp
mv /scrape/mongo.tmp /scrape/mongo.json
