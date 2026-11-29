# دليل النشر — نور | QUREO Platform

## أولًا: ليه مش Vercel؟

Vercel مصمّم لـ **Static Sites** و**Serverless Functions**، يعني كود بيشتغل لثواني/دقائق ثم يتوقف. مشروعنا مختلف:

| حاجة في مشروعنا | Vercel بيعمل إيه؟ |
|---|---|
| `server.listen()` وسيرفر شغال طول الوقت | Vercel متوقّع `export handler` مش سيرفر دائم |
| `data/store.enc` و`data/blobs/*.enc` على القرص | القرص بيتمسح بين الطلبات — البيانات والصور تضيع |
| `setImmediate(() => runSolveJob())` حل في الخلفية | الـ function بيتجمّد بعد الـ response — الحل هيقف نص الطريق |
| تسجيل دخول QUREO + عشرات الطلبات لمدة دقائق | Hobby timeout ~60 ثانية — الحل هيقطع |
| `liveClients` وrate limit في الذاكرة | كل invocation instance منفصل — الحالة تضيع |
| مفيش قاعدة بيانات/Redis/R2 | محتاج نضيفهم كلهم عشان Vercel يشتغل |

عشان Vercel يشتغل لازم نعيد المشروع على: DB خارجي + Redis + Object Storage + queue/worker. وحتى بعد كده محتاج سيرفر شغال للـ worker. يعني **شغل أكبر ومفيش فائدة**.

## الخطة المجانية بالكامل (بدون دومين)

- **Oracle Cloud Always Free** VM (Ubuntu 24.04 ARM) — سيرفر حقيقي دائم.
- **Let's Encrypt IP Certificate** — شهادة HTTPS **مجانية على الـ IP نفسه** (متاحة من يناير 2026). مفيش دومين ومفيش Cloudflare مطلوبين.
- الشهادة مدتها ~6 أيام و**تتجدد أوتوماتيك**.
- Cloudflare اختياري لاحقًا لو حصلت على دومين.

> ملاحظة: Oracle بيطلب كارت credit/debit **للتحقق من الهوية فقط**. الـ Always Free مش بيتخصم منه لو لزمت الحدود ومعملتش Upgrade لـ Pay-As-You-Go. لو حتى الكارت مش متاح عندك، قوللي وهشوف بديل للديمو بس.

---

## طريقة أسهل: سكربت واحد

بعد ما تخلق الـ VM وترفع الكود (الخطوة 3 أدناه)، شغّل:

```bash
bash /opt/noor/deploy/setup.sh
```

السكربت هيعمل الخطوات من 2 لـ 8 لوحده (تثبيت Node، توليد الأسرار، systemd، شهادة IP، nginx، النسخ الاحتياطي).
الخطوات المفصّلة أدناه موجودة لو حابب تعمل حاجة يدويًا أو تراجع أي خطوة.

## 1) إنشاء الـ VM على Oracle

1. سجّل في <https://www.oracle.com/cloud/free/> واختار **Start for free** (مش Free Trial).
2. من الـ Console: `Compute → Instances → Create Instance`.
3. الإعدادات:
   - **Image:** Ubuntu 24.04 (ARM).
   - **Shape:** `VM.Standard.A1.Flex` — `2 OCPU / 12 GB` (أو `1 OCPU / 6 GB` لو مفيش سعة).
   - **Boot volume:** 50 GB.
   - **SSH key:** ارفع مفتاح عام أو حمّل المفتاح الخاص وخليه في مكان آمن.
4. لو ظهر `Out of host capacity`: جرّب منطقة تانية (Frankfurt / London / Ashburn) أو قلّل لـ 1 OCPU.
5. افتح المنافذ:
   - `Compute → Instances → Your Instance → Networking → Ingress Rules`
   - أضف `0.0.0.0/0` على **TCP 80** و **TCP 443**.
   - متفتحش 3000 للعالم — الـ nginx هيبقى قدامه بس.
6. انسخ الـ **Public IP** وسمّيه `PUBLIC_IP` في أوامرك.

## 2) تجهيز Ubuntu

```bash
ssh -i ~/.ssh/noor_key ubuntu@PUBLIC_IP

sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx certbot rsync

node -v      # المفروض 22.x
sudo useradd -r -m -d /opt/noor -s /usr/sbin/nologin noor
sudo mkdir -p /opt/noor/data/blobs
sudo chown -R noor:noor /opt/noor
sudo chmod 700 /opt/noor/data
```

## 3) رفع الكود (من Windows PowerShell)

**ما تنقلش** `data/dev-key.txt` ولا `data/dev-admin.json` ولا `data/store.enc` — دول بيانات تطوير.

```powershell
$ip = "PUBLIC_IP"
$key = "$env:USERPROFILE\.ssh\noor_key"

scp -i $key -r .\server.js .\package.json .\DEPLOY.md .\lib .\public .\tools .\deploy ubuntu@$ip:/tmp/noor-app/
ssh -i $key ubuntu@$ip "sudo mkdir -p /opt/noor && sudo rsync -a /tmp/noor-app/ /opt/noor/ && sudo chown -R noor:noor /opt/noor && sudo chmod 700 /opt/noor/data"
```

## 4) توليد الأسرار على السيرفر

```bash
cd /opt/noor
read -rp "Public IP: " IP

# مفتاح تشفير البيانات
KEY_LINE=$(sudo -u noor node tools/gen-key.js 2>/dev/null | grep DATA_ENCRYPTION_KEY)

# باسورد الأدمن — بدون ما يظهر في تاريخ الأوامر
read -rs -p "ADMIN_PASSWORD: " ADMIN_PASSWORD; echo
HASH_LINE=$(sudo -u noor ADMIN_PASSWORD="$ADMIN_PASSWORD" node tools/hash-password.js 2>/dev/null | grep ADMIN_PASSWORD_HASH)
unset ADMIN_PASSWORD

# مسار أدمن سري
ADMIN_PATH=$(sudo -u noor node -e "console.log('/admin-' + require('crypto').randomBytes(12).toString('base64url'))")

sudo install -d -m 700 /etc/noor
sudo tee /etc/noor/env >/dev/null <<EOF
NODE_ENV=production
PORT=3000
DATA_ENCRYPTION_KEY=${KEY_LINE#DATA_ENCRYPTION_KEY=}
ADMIN_PATH=${ADMIN_PATH}
ADMIN_PASSWORD_HASH=${HASH_LINE#ADMIN_PASSWORD_HASH=}
TRUST_PROXY=1
PUBLIC_ORIGIN=https://${IP}
COOKIE_SECURE=1
# ADMIN_IP_ALLOWLIST=1.2.3.4/32
EOF
sudo chmod 600 /etc/noor/env
```

> لو حابب تقيد الأدمن على IP بيتك، افتح `#` من السطر الأخير واكتب IP الحالي بصيغة `1.2.3.4/32`. متعملش كده لو IP البيت بيتغير.

## 5) خدمة systemd

ملف `deploy/noor.service` جاهز ومفيش أي حاجة تتعدّل فيه.

```bash
sudo install -m 644 /opt/noor/deploy/noor.service /etc/systemd/system/noor.service
sudo systemctl daemon-reload
sudo systemctl enable --now noor
sudo systemctl status noor --no-pager
```

## 6) شهادة HTTPS مجانية على الـ IP

```bash
sudo systemctl stop nginx

sudo certbot certonly --standalone \
  --preferred-profile shortlived \
  --ip-address "$IP" \
  --agree-tos -m you@example.com \
  --non-interactive \
  --deploy-hook "systemctl reload nginx"
```

بدّل `you@example.com` ببريدك. بعدين:

```bash
sudo install -m 644 /opt/noor/deploy/nginx-ip.conf /etc/nginx/sites-available/noor
sudo sed -i "s/__IP__/$IP/g" /etc/nginx/sites-available/noor
sudo ln -sf /etc/nginx/sites-available/noor /etc/nginx/sites-enabled/noor
sudo rm -f /etc/nginx/sites-enabled/default

# حدّد التجديد: يومين قبل الانتهاء (الشهادة 6 أيام)
sudo sed -i 's/^renew_before_expiry = .*/renew_before_expiry = 2 days/' "/etc/letsencrypt/renewal/$IP.conf"

sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl enable --now certbot.timer
sudo certbot renew --dry-run
```

> تأكد إن `server_name` ومسارات الشهادة بقوا برقم الـ IP.

## 7) اختبار سريع

```bash
curl -I "https://$IP/"
curl -s "https://$IP/api/config"
sudo journalctl -u noor -n 50 --no-pager
```

المفروض:
- `HTTP/2 200`
- `/api/config` يرجع المسارات والأسعار.
- مفيش أخطاء في الـ journal.

الروابط:
- الطالب: `https://$IP/`
- الأدمن: `https://$IP/<ADMIN_PATH>` (القيمة من `/etc/noor/env`)

## 8) نسخة احتياطية يومية (مهمة)

```bash
sudo tee /etc/cron.daily/noor-backup >/dev/null <<'EOF'
#!/bin/sh
set -eu
DEST=/var/backups/noor
mkdir -p "$DEST"
tar -C /opt/noor -czf "$DEST/data-$(date +%F).tar.gz" data
find "$DEST" -name 'data-*.tar.gz' -mtime +14 -delete
EOF
sudo chmod 755 /etc/cron.daily/noor-backup
```

الملفات نفسها مشفّرة أصلاً (`store.enc` + blobs)، والنسخة بتفضل 14 يوم.

## 9) تحديث الكود لاحقًا

من PowerShell:

```powershell
scp -i $key -r .\server.js .\package.json .\DEPLOY.md .\lib .\public .\tools .\deploy ubuntu@$ip:/tmp/noor-app/
ssh -i $key ubuntu@$ip "sudo mkdir -p /opt/noor && sudo rsync -a /tmp/noor-app/ /opt/noor/ && sudo chown -R noor:noor /opt/noor && sudo systemctl restart noor"
```

## 10) Cloudflare لاحقًا (اختياري)

لما تجيب دومين:
1. أضف الدومين في Cloudflare ووجّه nameservers.
2. اعمل **Origin Certificate** وركّبه على nginx بدل Let's Encrypt.
3. اضبط SSL mode على **Strict**.
4. اضيف `ADMIN_IP_ALLOWLIST` و`PUBLIC_ORIGIN=https://your-domain`.
5. فعّل `TRUST_PROXY=1` (موجود أصلًا).

لحد ما تحصل على دومين، شهادة IP المجانية كافية وآمنة.
