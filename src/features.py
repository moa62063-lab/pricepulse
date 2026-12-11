# features.py — تنضيف الداتا وبناء الـ Features والـ Labels من الماضي بس (ممنوع Leakage)
#
# حقائق الداتا الحقيقية (اتقاست فعليًا من data/raw):
# - fact_price: ‏64,679 صف × 1,954 منتج × 43 تاريخ (2024-12-19 → 2025-10-31).
# - التواريخ لقطات (Snapshots) مش أيام متتالية: 39 من 42 فجوة بين تاريخين = 7 أيام بالظبط،
#   والباقي 8 و17 و18 يوم. يعني الإيقاع أسبوعي فعليًا.
# - عشان كده الـ lag والـ rolling بيتحسبوا بالتاريخ الفعلي (أيام حقيقية)، والـ label لكل أفق
#   هو سعر أقرب لقطة متاحة حوالين (اليوم + الأفق): لأفق 7 بيطلع +7 أيام فعليًا،
#   ولأفق 30 بيطلع +28 يوم فعليًا (أقرب لقطة أسبوعية).
#
# قرارات التنضيف (موثقة في STEPS.md خطوات 4-5):
# - review_count اتشال خالص: فاضي 95.4%.
# - regular_price الفاضي (46.3%) بيتملى بـ price نفسه (معناها مفيش خصم)، ومنه عمود discount_pct.
# - rating الفاضي (27.9%) بيتملى بوسيط تقييم نفس المنتج، وبعده الوسيط العام.
# - in_stock الفاضي (6.9%) بيتملى بـ 1 (القيمة الغالبة).
# - is_outlier=1 (348 صف) بيتبعد من داتا التدريب/التقييم بس، مش من الداتا الخام.
# - brand_name بديل الـ category — dim_product الحقيقي مفيهوش category أصلًا.

from __future__ import annotations

import numpy as np
import pandas as pd

FEATURE_COLS = [
    "price",
    "prev_price",
    "lag_7",
    "rolling_mean_7",
    "rolling_mean_14",
    "price_change_pct",
    "discount_pct",
    "day_of_week",
    "brand_code",
    "rating",
    "in_stock",
]

HORIZONS = {7: 3, 30: 4}  # الأفق بالأيام : أقصى فرق مقبول بين تاريخ الليبل والهدف


def load_data(data_dir: str = "data/raw") -> pd.DataFrame:
    """بيقرأ الـ 4 جداول، بيربطهم، بينضف، ويرجع جدول تحليلي مرتب (منتج، تاريخ).

    is_outlier=1 بيتبعد هنا لأنه بيتبعد من أي تدريب/تقييم — الداتا الخام على الديسك
    زي ما هي. الأعمدة الناتجة: product_key, full_date, price, regular_price,
    discount_pct, rating, in_stock, brand_name, brand_code.
    """
    fact = pd.read_csv(f"{data_dir}/fact_price.csv")
    dim_date = pd.read_csv(f"{data_dir}/dim_date.csv")
    dim_product = pd.read_csv(f"{data_dir}/dim_product.csv")

    fact = fact.merge(dim_date[["date_key", "full_date"]], on="date_key", how="left")
    fact = fact.merge(
        dim_product[["product_key", "brand_name"]], on="product_key", how="left"
    )
    fact["full_date"] = pd.to_datetime(fact["full_date"])

    # brand_code ثابت لكل منتج (البراند مش بيتبدل عبر الزمن في الداتا دي)
    brands = sorted(dim_product["brand_name"].fillna("unknown").unique())
    brand_to_code = {b: i for i, b in enumerate(brands)}
    fact["brand_name"] = fact["brand_name"].fillna("unknown")
    fact["brand_code"] = fact["brand_name"].map(brand_to_code).astype(int)

    fact = fact[fact["price"].notna() & (fact["price"] > 0)].copy()
    if "is_outlier" in fact.columns:
        fact = fact[fact["is_outlier"] != 1].copy()

    # ملء القيم الفاضية
    fact["regular_price"] = fact["regular_price"].fillna(fact["price"])
    fact["discount_pct"] = (
        (fact["regular_price"] - fact["price"]) / fact["regular_price"] * 100
    ).clip(lower=-100, upper=100)
    rating_median_by_product = fact.groupby("product_key")["rating"].transform("median")
    global_rating_median = float(fact["rating"].median())
    fact["rating"] = fact["rating"].fillna(rating_median_by_product).fillna(
        global_rating_median
    )
    fact["in_stock"] = fact["in_stock"].fillna(1).astype(int)

    fact = fact.sort_values(["product_key", "full_date"]).reset_index(drop=True)
    return fact


def _series_features(dates_days: np.ndarray, prices: np.ndarray) -> pd.DataFrame:
    """Features سلاسل زمنية لمنتج واحد من مصفوفات التاريخ (بالأيام) والأسعار.

    كل قيمة عند الصف i بتستخدم أسعار من i ونازل بس — مفيش أي نظر للمستقبل.
    """
    n = len(prices)
    prev_price = np.full(n, np.nan)
    if n > 1:
        prev_price[1:] = prices[:-1]
    lag_7 = np.full(n, np.nan)
    rolling_mean_7 = np.full(n, np.nan)
    rolling_mean_14 = np.full(n, np.nan)
    for i in range(n):
        t = dates_days[i]
        j = np.searchsorted(dates_days, t - 7, side="right") - 1
        if j >= 0:
            lag_7[i] = prices[j]
        lo7 = np.searchsorted(dates_days, t - 7, side="right")
        rolling_mean_7[i] = prices[lo7 : i + 1].mean()
        lo14 = np.searchsorted(dates_days, t - 14, side="right")
        rolling_mean_14[i] = prices[lo14 : i + 1].mean()
    with np.errstate(divide="ignore", invalid="ignore"):
        change = np.where(
            prev_price > 0, (prices - prev_price) / prev_price * 100, np.nan
        )
    return pd.DataFrame(
        {
            "price": prices,
            "prev_price": prev_price,
            "lag_7": lag_7,
            "rolling_mean_7": rolling_mean_7,
            "rolling_mean_14": rolling_mean_14,
            "price_change_pct": change,
        }
    )


def _labels(
    dates_days: np.ndarray, prices: np.ndarray, horizon: int, tol: int
) -> tuple[np.ndarray, np.ndarray]:
    """سعر أقرب لقطة مستقبلية حوالين (t + horizon) لكل صف، وتاريخها الفعلي بالأيام."""
    n = len(prices)
    label = np.full(n, np.nan)
    label_day = np.full(n, np.nan)
    for i in range(n):
        if i + 1 >= n:
            break
        future = np.arange(i + 1, n)
        diffs = np.abs(dates_days[future] - (dates_days[i] + horizon))
        k = int(future[int(np.argmin(diffs))])
        if diffs.min() <= tol:
            label[i] = prices[k]
            label_day[i] = dates_days[k]
    return label, label_day


def build_dataset(df: pd.DataFrame, horizon: int) -> pd.DataFrame:
    """بيبني داتا التدريب/التقييم لأفق معين: features عند t + الليبل (سعر t+horizon)."""
    tol = HORIZONS[horizon]
    parts = []
    for _, g in df.groupby("product_key", sort=False):
        g = g.sort_values("full_date")
        days = g["full_date"].values.astype("datetime64[D]").astype(int)
        prices = g["price"].to_numpy(dtype=float)
        feats = _series_features(days, prices)
        label, label_day = _labels(days, prices, horizon, tol)
        part = pd.DataFrame(
            {
                "product_key": g["product_key"].to_numpy(),
                "full_date": g["full_date"].to_numpy(),
                "brand_code": g["brand_code"].to_numpy(),
                "discount_pct": g["discount_pct"].to_numpy(),
                "rating": g["rating"].to_numpy(),
                "in_stock": g["in_stock"].to_numpy(),
                "day_of_week": g["full_date"].dt.dayofweek.to_numpy(),
                "label": label,
                "label_gap_days": label_day - days,
            }
        )
        part = pd.concat([part, feats], axis=1)
        parts.append(part)
    out = pd.concat(parts, ignore_index=True)
    out = out.dropna(subset=FEATURE_COLS + ["label"]).reset_index(drop=True)
    return out


def make_history_frame(df: pd.DataFrame) -> dict[int, pd.DataFrame]:
    """تاريخ كل منتج (بعد التنضيف) — الـ API بيبني منه features لحظة التوقع."""
    keep = ["full_date", "price", "regular_price", "discount_pct", "rating",
            "in_stock", "brand_code", "brand_name"]
    return {
        int(k): v.sort_values("full_date")[keep].reset_index(drop=True)
        for k, v in df.groupby("product_key")
    }


def features_for_product(history: pd.DataFrame) -> pd.DataFrame:
    """صف features واحد لمنتج من آخر لقطة في تاريخه — نفس منطق التدريب بالظبط."""
    days = history["full_date"].values.astype("datetime64[D]").astype(int)
    prices = history["price"].to_numpy(dtype=float)
    feats = _series_features(days, prices)
    last = feats.iloc[-1]
    last_row = history.iloc[-1]
    row = {
        "price": float(last["price"]),
        "prev_price": float(last["prev_price"]),
        "lag_7": float(last["lag_7"]),
        "rolling_mean_7": float(last["rolling_mean_7"]),
        "rolling_mean_14": float(last["rolling_mean_14"]),
        "price_change_pct": float(last["price_change_pct"]),
        "discount_pct": float(last_row["discount_pct"]),
        "day_of_week": int(pd.to_datetime(last_row["full_date"]).dayofweek),
        "brand_code": int(last_row["brand_code"]),
        "rating": float(last_row["rating"]),
        "in_stock": int(last_row["in_stock"]),
    }
    return pd.DataFrame([row])[FEATURE_COLS]
