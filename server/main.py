# main.py — FastAPI لتوقع أسعار PricePulse (أفق 7 أو 30 يوم)
# التشغيل بعد التدريب:
#   cd pricepulse-ml && uvicorn api.main:app --port 8000
# أمثلة:
#   GET /health
#   GET /products
#   GET /predict?product_key=3&horizon=7
#
# الموديل مباشر (Direct): موديل منفصل لكل أفق اتدرب على الليبل = سعر أقرب لقطة
# حوالين (اليوم + الأفق). مفيش توقع تكراري — كل أفق له موديله.

from __future__ import annotations

import sys
from pathlib import Path

import joblib
import pandas as pd
from fastapi import FastAPI, HTTPException, Query

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from features import FEATURE_COLS, features_for_product  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
MODEL_PATH = ROOT / "models" / "pricepulse_models.joblib"
SUPPORTED_HORIZONS = (7, 30)

app = FastAPI(
    title="PricePulse ML API",
    description="Per-product price forecast — direct models for 7-day and 30-day horizons",
)

_artifact = None
_product_names = None
_summary = None


def get_product_names():
    """أسماء المنتجات من dim_product.csv (الـ artifact بيخزن البراند بس)."""
    global _product_names
    if _product_names is None:
        path = ROOT / "data" / "raw" / "dim_product.csv"
        _product_names = {}
        if path.exists():
            dim = pd.read_csv(path)
            _product_names = {
                int(r.product_key): {
                    "name": str(r.name),
                    "asin": str(r.asin),
                    "url": str(r.url),
                }
                for r in dim.itertuples()
            }
    return _product_names


def get_artifact():
    global _artifact
    if _artifact is None:
        if not MODEL_PATH.exists():
            raise HTTPException(
                status_code=503,
                detail="Model not trained yet — run: python src/train.py",
            )
        _artifact = joblib.load(MODEL_PATH)
    return _artifact


@app.get("/health")
def health():
    return {"status": "ok", "model_ready": MODEL_PATH.exists()}


@app.get("/products")
def products():
    art = get_artifact()
    names = get_product_names()
    return [
        {
            "product_key": str(k),
            "name": names.get(int(k), {}).get("name"),
            "brand_name": str(v["brand_name"].iloc[-1]),
            "last_date": str(pd.to_datetime(v["full_date"].iloc[-1]).date()),
            "last_price": round(float(v["price"].iloc[-1]), 2),
            "snapshots": len(v),
        }
        for k, v in sorted(art["history"].items())
    ]


@app.get("/predict")
def predict(
    product_key: str = Query(..., description="product_key من dim_product / fact_price"),
    horizon: int = Query(7, description="أفق التوقع بالأيام: 7 أو 30"),
):
    if horizon not in SUPPORTED_HORIZONS:
        raise HTTPException(
            status_code=422,
            detail=f"horizon must be one of {SUPPORTED_HORIZONS}",
        )
    art = get_artifact()
    history = art["history"].get(int(product_key))
    if history is None:
        raise HTTPException(status_code=404, detail=f"product_key {product_key} not found")
    span_days = (
        pd.to_datetime(history["full_date"].iloc[-1])
        - pd.to_datetime(history["full_date"].iloc[0])
    ).days
    if len(history) < 3 or span_days < 7:
        raise HTTPException(
            status_code=422,
            detail=f"product {product_key} has only {len(history)} snapshots over "
                   f"{span_days} days — not enough history to build features",
        )
    feats = features_for_product(history)
    if feats.isna().any().any():
        raise HTTPException(
            status_code=422,
            detail=f"product {product_key} history is too short to build all features",
        )
    pred = float(art["models"][horizon].predict(feats[FEATURE_COLS])[0])
    last_price = float(history["price"].iloc[-1])
    return {
        "product_key": str(int(product_key)),
        "brand_name": str(history["brand_name"].iloc[-1]),
        "horizon_days": horizon,
        "last_known_date": str(pd.to_datetime(history["full_date"].iloc[-1]).date()),
        "last_known_price": round(last_price, 2),
        "predicted_price": round(pred, 2),
        "change_pct": round((pred - last_price) / last_price * 100, 2)
        if last_price
        else None,
    }


# ---------------------------------------------------------------------------
# إضافات الفرونت إند (frontend/) — endpoints جديدة بس، الحالية زي ما هي.
# ---------------------------------------------------------------------------


@app.get("/history")
def history(product_key: str = Query(..., description="product_key من dim_product / fact_price")):
    """تاريخ أسعار منتج كامل (بعد التنضيف، من غير outliers) مرتب زمنيًا."""
    art = get_artifact()
    hist = art["history"].get(int(product_key))
    if hist is None:
        raise HTTPException(status_code=404, detail=f"product_key {product_key} not found")
    names = get_product_names().get(int(product_key), {})
    return {
        "product_key": str(int(product_key)),
        "name": names.get("name"),
        "brand_name": str(hist["brand_name"].iloc[-1]),
        "asin": names.get("asin"),
        "url": names.get("url"),
        "history": [
            {
                "date": str(pd.to_datetime(d).date()),
                "price": round(float(p), 2),
            }
            for d, p in zip(hist["full_date"], hist["price"])
        ],
    }


@app.get("/summary")
def summary():
    """أرقام الواجهة الرئيسية من الداتا الخام نفسها + أكبر التغيّرات السعرية."""
    global _summary
    if _summary is None:
        raw = ROOT / "data" / "raw"
        fact = pd.read_csv(raw / "fact_price.csv")
        dim_date = pd.read_csv(raw / "dim_date.csv")
        dim_product = pd.read_csv(raw / "dim_product.csv")
        dim_seller = pd.read_csv(raw / "dim_seller.csv")
        dates = pd.to_datetime(dim_date["full_date"])
        _summary = {
            "products": int(dim_product["product_key"].nunique()),
            "records": int(len(fact)),
            "median_price": round(float(fact["price"].median()), 2),
            "snapshots": int(dim_date["full_date"].nunique()),
            "date_min": str(dates.min().date()),
            "date_max": str(dates.max().date()),
            "brands": int(dim_product["brand_name"].nunique()),
            "sellers": int(dim_seller["seller_key"].nunique()),
            "synthetic_pct": round(float((fact["is_synthetic"] == 1).mean()) * 100, 1)
            if "is_synthetic" in fact.columns
            else None,
            "outliers": int((fact["is_outlier"] == 1).sum())
            if "is_outlier" in fact.columns
            else 0,
        }
    # أكبر التغيّرات السعرية من تاريخ الـ artifact (بيتغيرش، بيتحسب مرة ويتكاش)
    if "top_movers" not in _summary:
        art = get_artifact()
        names = get_product_names()
        movers = []
        for k, v in art["history"].items():
            if len(v) < 2:
                continue
            first, last = float(v["price"].iloc[0]), float(v["price"].iloc[-1])
            if first <= 0:
                continue
            movers.append(
                {
                    "product_key": str(k),
                    "name": names.get(int(k), {}).get("name"),
                    "brand_name": str(v["brand_name"].iloc[-1]),
                    "first_price": round(first, 2),
                    "last_price": round(last, 2),
                    "change_pct": round((last - first) / first * 100, 1),
                    "snapshots": len(v),
                }
            )
        movers.sort(key=lambda m: abs(m["change_pct"]), reverse=True)
        _summary["top_movers"] = movers[:8]
    return _summary


# الفرونت الثابت (frontend/) على الروت — لازم يبقى آخر حاجة عشان ميغطيش الـ API.
FRONTEND_DIR = ROOT / "frontend"
if FRONTEND_DIR.exists():
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
