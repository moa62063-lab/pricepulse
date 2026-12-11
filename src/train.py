# train.py — تدريب وتقييم موديلات PricePulse (أفق 7 و30 يوم)
# التشغيل:  cd pricepulse-ml && pip install -r requirements.txt && python src/train.py
# المخرجات:
#   models/pricepulse_models.joblib   — موديل LightGBM لكل أفق + الـ history + الـ metadata
#   outputs/metrics_comparison.csv    — MAE/RMSE/MAPE لكل موديل × أفق × split
#   outputs/feature_importance_h7.csv / _h30.csv
#   outputs/actual_vs_predicted_h7.png
#
# القواعد: تقسيم بالزمن فقط (70% تدريب / 15% تحقق / 15% اختبار نهائي حسب تاريخ اللقطة)،
# وصفوف التدريب اللي الليبل بتاعها بيقع في فترة التحقق بتتشال (purge) عشان مفيش leakage،
# والـ features كلها من الماضي بس (features.py).

from __future__ import annotations

import sys
from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from features import FEATURE_COLS, build_dataset, load_data, make_history_frame  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data" / "raw"
MODELS_DIR = ROOT / "models"
OUTPUTS_DIR = ROOT / "outputs"

LGBM_CONFIGS = [
    {"n_estimators": 600, "learning_rate": 0.05, "num_leaves": 31},
    {"n_estimators": 600, "learning_rate": 0.03, "num_leaves": 63},
    {"n_estimators": 400, "learning_rate": 0.08, "num_leaves": 15},
]


def mae(y, p):
    return float(np.mean(np.abs(np.asarray(y, float) - np.asarray(p, float))))


def rmse(y, p):
    return float(np.sqrt(np.mean((np.asarray(y, float) - np.asarray(p, float)) ** 2)))


def mape(y, p):
    y = np.asarray(y, float)
    p = np.asarray(p, float)
    m = y != 0
    return float(np.mean(np.abs((y[m] - p[m]) / y[m])) * 100)


def metrics_row(model, horizon, split, y, p):
    return {
        "model": model,
        "horizon_days": horizon,
        "split": split,
        "MAE": round(mae(y, p), 4),
        "RMSE": round(rmse(y, p), 4),
        "MAPE_%": round(mape(y, p), 2),
        "n": len(y),
    }


def time_split(ds: pd.DataFrame):
    """تقسيم زمني 70/15/15 حسب تاريخ اللقطة + purge لصفوف التدريب اللي ليبلها في التحقق."""
    dates = np.sort(ds["full_date"].unique())
    cut1 = dates[int(len(dates) * 0.70)]
    cut2 = dates[int(len(dates) * 0.85)]
    label_date = ds["full_date"] + pd.to_timedelta(ds["label_gap_days"], unit="D")
    train = ds[(ds["full_date"] < cut1) & (label_date < cut1)]
    val = ds[(ds["full_date"] >= cut1) & (ds["full_date"] < cut2)]
    test = ds[ds["full_date"] >= cut2]
    return train, val, test, pd.Timestamp(cut1), pd.Timestamp(cut2)


def run_horizon(horizon: int, df: pd.DataFrame, rows: list[dict]):
    from lightgbm import LGBMRegressor
    from xgboost import XGBRegressor

    ds = build_dataset(df, horizon)
    train, val, test, cut1, cut2 = time_split(ds)
    print(f"\n=== horizon {horizon}d | dataset {len(ds)} rows | "
          f"train {len(train)} | val {len(val)} | test {len(test)} | "
          f"cuts {cut1.date()} / {cut2.date()} | "
          f"label gap mean {ds['label_gap_days'].mean():.1f}d ===")

    # Baselines على التحقق والاختبار
    for split_name, split in [("validation", val), ("test", test)]:
        rows.append(metrics_row("Naive (current price)", horizon, split_name,
                                split["label"], split["price"]))
        rows.append(metrics_row("Moving Average 14", horizon, split_name,
                                split["label"], split["rolling_mean_14"]))

    # LightGBM: اختيار أخف إعدادات على التحقق، وبعدين تقييم نهائي على الاختبار
    best = None
    for cfg in LGBM_CONFIGS:
        m = LGBMRegressor(**cfg, random_state=42, verbose=-1)
        m.fit(train[FEATURE_COLS], train["label"],
              eval_set=[(val[FEATURE_COLS], val["label"])],
              callbacks=[__import__("lightgbm").early_stopping(50, verbose=False)])
        score = mae(val["label"], m.predict(val[FEATURE_COLS]))
        print(f"  lgbm cfg {cfg} -> val MAE {score:.4f} (best_iter {m.best_iteration_})")
        if best is None or score < best[0]:
            best = (score, cfg, m)
    _, best_cfg, lgbm = best
    print(f"  chosen lgbm cfg: {best_cfg}")
    rows.append(metrics_row("LightGBM", horizon, "train",
                            train["label"], lgbm.predict(train[FEATURE_COLS])))
    rows.append(metrics_row("LightGBM", horizon, "validation",
                            val["label"], lgbm.predict(val[FEATURE_COLS])))
    rows.append(metrics_row("LightGBM", horizon, "test",
                            test["label"], lgbm.predict(test[FEATURE_COLS])))

    # XGBoost للمقارنة
    xgb = XGBRegressor(n_estimators=600, learning_rate=0.05, max_depth=6,
                       subsample=0.9, colsample_bytree=0.9, random_state=42,
                       early_stopping_rounds=50, n_jobs=4)
    xgb.fit(train[FEATURE_COLS], train["label"],
            eval_set=[(val[FEATURE_COLS], val["label"])], verbose=False)
    rows.append(metrics_row("XGBoost", horizon, "validation",
                            val["label"], xgb.predict(val[FEATURE_COLS])))
    rows.append(metrics_row("XGBoost", horizon, "test",
                            test["label"], xgb.predict(test[FEATURE_COLS])))

    imp = pd.DataFrame({"feature": FEATURE_COLS,
                        "importance": lgbm.feature_importances_}).sort_values(
        "importance", ascending=False)
    imp.to_csv(OUTPUTS_DIR / f"feature_importance_h{horizon}.csv", index=False)
    return lgbm, test


def main() -> None:
    MODELS_DIR.mkdir(exist_ok=True)
    OUTPUTS_DIR.mkdir(exist_ok=True)

    raw = load_data(str(DATA_DIR))
    print(f"clean rows: {len(raw)} | products: {raw['product_key'].nunique()} | "
          f"dates: {raw['full_date'].min().date()} -> {raw['full_date'].max().date()} | "
          f"unique dates: {raw['full_date'].nunique()}")

    rows: list[dict] = []
    models = {}
    test_h7 = None
    for horizon in (7, 30):
        model, test = run_horizon(horizon, raw, rows)
        models[horizon] = model
        if horizon == 7:
            test_h7 = test

    table = pd.DataFrame(rows)
    table.to_csv(OUTPUTS_DIR / "metrics_comparison.csv", index=False)
    print("\n=== METRICS (real run) ===")
    print(table.to_string(index=False))

    history = make_history_frame(raw)
    joblib.dump(
        {
            "models": models,
            "feature_cols": FEATURE_COLS,
            "history": history,
            "trained_on": {
                "rows_clean": int(len(raw)),
                "products": int(raw["product_key"].nunique()),
                "date_min": str(raw["full_date"].min().date()),
                "date_max": str(raw["full_date"].max().date()),
            },
        },
        MODELS_DIR / "pricepulse_models.joblib",
    )
    print(f"\nsaved: {MODELS_DIR / 'pricepulse_models.joblib'}")

    # رسم: حقيقي vs متوقع (اختبار، أفق 7) لأكتر منتج عنده صفوف اختبار
    top = test_h7["product_key"].value_counts().idxmax()
    sample = test_h7[test_h7["product_key"] == top].sort_values("full_date")
    plt.figure(figsize=(10, 4))
    plt.plot(sample["full_date"], sample["label"], label="Actual", marker="o", markersize=3)
    plt.plot(sample["full_date"], models[7].predict(sample[FEATURE_COLS]),
             label="LightGBM predicted (7d)", marker="x", markersize=3)
    plt.title(f"Actual vs Predicted (test, horizon 7d) — product_key={top}")
    plt.xlabel("Snapshot date")
    plt.ylabel("Price")
    plt.legend()
    plt.tight_layout()
    plt.savefig(OUTPUTS_DIR / "actual_vs_predicted_h7.png", dpi=120)
    print(f"saved: {OUTPUTS_DIR / 'actual_vs_predicted_h7.png'}")


if __name__ == "__main__":
    main()
