# PricePulse — Deployment

المشروع ده خدمة واحدة بس: الـ FastAPI بيقدّم الـ API والـ frontend من نفس المكان،
فمش محتاج Vercel للفرونت وخدمة تانية للباك إند. ارفعه كله على Render أو Railway
وهيطلع لك لينك واحد شغال.

## Render (الأسهل — ملف render.yaml جاهز)

1. ارفع فولدر `pricepulse-deploy` ده على GitHub repo جديد (أو ضيفه في repo المشروع).
2. على render.com: New → Blueprint → اختار الـ repo.
3. Render هيقرأ `render.yaml` لوحده (build + start + health check جاهزين).
4. دوس Apply واستنى الـ build يخلص، وبعدين افتح اللينك اللي هيطلع.
5. اتأكد: افتح `<اللينك>/health` — لازم يرد `{"status":"ok","model_ready":true}`.

ملحوظة: خطة Render المجانية بتنام بعد فترة خمول، فأول فتح بعد النوم بياخد
حوالي دقيقة على ما تصحى. افتح اللينك قبل المناقشة بشوية عشان تبقى صاحية.

## Railway (بديل)

1. ارفع نفس الفولدر على GitHub.
2. على railway.app: New Project → Deploy from GitHub repo.
3. Railway هيقرأ الـ `Procfile` ويشغّل نفس أمر الـ start.
4. من Settings → Networking اعمل Generate Domain عشان يطلع لك لينك عام.

## اللي جوه الحزمة

- `api/main.py` — الـ FastAPI (بيقدّم الـ frontend كمان من نفس الخدمة)
- `frontend/` — الواجهة
- `models/pricepulse_models.joblib` — الموديلات المدرّبة
- `data/raw/` — ملفات الـ CSV اللي الـ API بيقراها
- `requirements.txt` — المكتبات
- `render.yaml` + `Procfile` — إعدادات التشغيل جاهزة

أمر التشغيل في الحالتين:
`uvicorn api.main:app --host 0.0.0.0 --port $PORT`
