#!/usr/bin/env bash
# One-shot VPS setup for Noor QUREO platform (Ubuntu 24.04 ARM).
# Run AFTER copying the project to /opt/noor.
set -euo pipefail

if [[ ! -f /opt/noor/server.js ]]; then
  echo "ERROR: /opt/noor/server.js not found. Upload the project first." >&2
  exit 1
fi

read -rp "Public IP: " IP
if ! [[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: Invalid IPv4 address." >&2
  exit 1
fi

read -rp "Email for Let's Encrypt: " EMAIL
if [[ -z "$EMAIL" ]]; then
  echo "ERROR: Email is required." >&2
  exit 1
fi

read -rs -p "Admin password: " ADMIN_PASSWORD; echo
if [[ -z "$ADMIN_PASSWORD" ]]; then
  echo "ERROR: Admin password is required." >&2
  exit 1
fi

read -rp "Admin IP allowlist (CIDR, or Enter to skip): " ADMIN_IP

echo "[1/7] Installing packages..."
sudo apt-get update -y
sudo apt-get upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx certbot rsync

echo "[2/7] Preparing service user and directories..."
if ! id -u noor >/dev/null 2>&1; then
  sudo useradd -r -m -d /opt/noor -s /usr/sbin/nologin noor
fi
sudo mkdir -p /opt/noor/data/blobs
sudo chown -R noor:noor /opt/noor
sudo chmod 700 /opt/noor/data

echo "[3/7] Generating secrets..."
KEY_LINE=$(sudo -u noor node /opt/noor/tools/gen-key.js 2>/dev/null | grep DATA_ENCRYPTION_KEY)
HASH_LINE=$(sudo -u noor env ADMIN_PASSWORD="$ADMIN_PASSWORD" node /opt/noor/tools/hash-password.js 2>/dev/null | grep ADMIN_PASSWORD_HASH)
ADMIN_PATH=$(sudo -u noor node -e "console.log('/admin-' + require('crypto').randomBytes(12).toString('base64url'))")
unset ADMIN_PASSWORD

sudo install -d -m 700 /etc/noor
{
  echo "NODE_ENV=production"
  echo "PORT=3000"
  echo "DATA_ENCRYPTION_KEY=${KEY_LINE#DATA_ENCRYPTION_KEY=}"
  echo "ADMIN_PATH=${ADMIN_PATH}"
  echo "ADMIN_PASSWORD_HASH=${HASH_LINE#ADMIN_PASSWORD_HASH=}"
  echo "TRUST_PROXY=1"
  echo "PUBLIC_ORIGIN=https://${IP}"
  echo "COOKIE_SECURE=1"
  if [[ -n "$ADMIN_IP" ]]; then
    echo "ADMIN_IP_ALLOWLIST=${ADMIN_IP}"
  else
    echo "# ADMIN_IP_ALLOWLIST=1.2.3.4/32"
  fi
} | sudo tee /etc/noor/env >/dev/null
sudo chmod 600 /etc/noor/env

echo "[4/7] Installing systemd service..."
sudo install -m 644 /opt/noor/deploy/noor.service /etc/systemd/system/noor.service
sudo systemctl daemon-reload

echo "[5/7] Requesting free IP certificate from Let's Encrypt..."
sudo systemctl stop nginx || true
sudo certbot certonly --standalone \
  --preferred-profile shortlived \
  --ip-address "$IP" \
  --agree-tos -m "$EMAIL" \
  --non-interactive \
  --deploy-hook "systemctl reload nginx"

echo "[6/7] Configuring nginx..."
sudo install -m 644 /opt/noor/deploy/nginx-ip.conf /etc/nginx/sites-available/noor
sudo sed -i "s/__IP__/$IP/g" /etc/nginx/sites-available/noor
sudo ln -sf /etc/nginx/sites-available/noor /etc/nginx/sites-enabled/noor
sudo rm -f /etc/nginx/sites-enabled/default
RENEW_CONF="/etc/letsencrypt/renewal/$IP.conf"
if [[ -f "$RENEW_CONF" ]]; then
  sudo sed -i 's/^renew_before_expiry = .*/renew_before_expiry = 2 days/' "$RENEW_CONF"
fi
sudo nginx -t

echo "[7/7] Enabling services and backup..."
sudo systemctl enable --now noor
sudo systemctl enable --now nginx
sudo systemctl enable --now certbot.timer
sudo tee /etc/cron.daily/noor-backup >/dev/null <<'EOF'
#!/bin/sh
set -eu
DEST=/var/backups/noor
mkdir -p "$DEST"
tar -C /opt/noor -czf "$DEST/data-$(date +%F).tar.gz" data
find "$DEST" -name 'data-*.tar.gz' -mtime +14 -delete
EOF
sudo chmod 755 /etc/cron.daily/noor-backup

echo
echo "DONE ✅"
echo "Student: https://$IP/"
echo "Admin:   https://$IP$ADMIN_PATH"
echo "Environment file: /etc/noor/env (mode 600)"
echo "If certbot.timer is working, the 6-day IP certificate renews automatically."
