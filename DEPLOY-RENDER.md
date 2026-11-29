# نشر ديمو على Render (بدون كارت)

## تحذير مهم

الـ Free plan على Render:
- **مفيش كارت مطلوب**.
- السيرفر **بينام بعد 15 دقيقة بدون زيارة** وأول طلب بعد النوم بياخد ~دقيقة.
- **القرص مش دائم** — `data/store.enc` والصور المشفّرة هتضيع عند أي restart/deploy.

يعني ده **للديمو والتجربة فقط**. ما تستخدمهوش ببيانات/فلوس طلبة حقيقيين. للشغل الحقيقي نرجّع لـ `DEPLOY.md` (Oracle مجاني بقرص دائم).

## 1) اعمل repo على GitHub

GitHub مجاني ومفيش كارت مطلوب.

```powershell
cd "C:\Users\yousef\Documents\Default Project"

git init
git add server.js package.json lib public tools deploy render.yaml .gitignore DEPLOY-RENDER.md README.md DEPLOY.md
git commit -m "Noor QUREO demo"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

بدّل `YOUR_USERNAME/YOUR_REPO` بحسابك.

> متعملش `git add .` — عشان `.gitignore` يمنع رفع `data/` وأي أسرار.

## 2) اعمل Web Service على Render

1. افتح <https://render.com> وسجّل بحساب GitHub (بدون كارت).
2. `New + → Web Service` واربط الـ repo.
3. لو ظهر Blueprint `render.yaml`، وافق عليه. لو لا، اضبط يدويًا:

| الحقل | القيمة |
|---|---|
| Name | `noor-qureo` |
| Runtime | `Node` |
| Build Command | فاضي |
| Start Command | `node server.js` |
| Plan | `Free` |

## 3) أضف الأسرار في Environment

في تبويب **Environment** أضف 3 متغيرات بالقيم اللي بعتها لك:

| Key | Value |
|---|---|
| `DATA_ENCRYPTION_KEY` | القيمة اللي بدأت بـ `hq5c...` |
| `ADMIN_PATH` | `/admin-zfK23v1rUZpgaZkM` |
| `ADMIN_PASSWORD_HASH` | القيمة اللي بدأت بـ `scrypt$...` |

الباقي (`NODE_ENV`, `TRUST_PROXY`, `COOKIE_SECURE`) موجود في `render.yaml`.

> `PUBLIC_ORIGIN` مش محتاج — السيرفر هيقرأ الـ host من Render تلقائيًا.

## 4) انشر واختبر

اضغط **Create Web Service** واستنّي حتى.Status يبقى `Live`.

- رابط الطالب: `https://noor-qureo.onrender.com/`
- رابط الأدمن: `https://noor-qureo.onrender.com/admin-zfK23v1rUZpgaZkM`
- باسورد الأدمن: القيمة اللي بعتها لك في الشات.

أول فتح بعد النوم هياخد حوالي دقيقة — ده طبيعي.

## 5) لو حبيت تمنع النوم مؤقتًا

استخدم خدمة ping مجانية (زي cron-job.org) تعمل GET كل 10 دقائق على `/api/config`.
ده بيخلي السيرفر صاحي طول ما الـ 750 ساعة المجانية متاحة.

## 6) الرجوع للنسخة الحقيقية

لما يتاح كارت/بيانات، روح لـ `DEPLOY.md` واعمل Oracle VM + شهادة IP. هناك الملفات والبيانات هتكون دائمة.
