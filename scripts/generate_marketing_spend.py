"""
Generate synthetic quarterly marketing/sales spend (data/marketing_spend.json)
from data/leads.csv, for CAC and channel ROI reporting.
"""

import json
import os

import numpy as np
import pandas as pd

SEED = 42
NOISE_MEAN, NOISE_STD = 1.0, 0.12
REGION_COST_SPREAD = 0.10  # region multipliers fall within +/-10%

# Baseline cost per lead (USD) by channel:
#   Outbound    $300  highest: SDR salaries, tooling, and data for each lead
#   Paid Search $180  competitive B2B ad auctions
#   Webinar     $120  production and promotion spread across many attendees
#   Partner     $100  shared co-marketing costs
#   Referral     $50  lowest: mostly small incentives and admin
BASE_CPL = {
    "Outbound": 300,
    "Paid Search": 180,
    "Webinar": 120,
    "Partner": 100,
    "Referral": 50,
}
DEFAULT_CPL = 150  # fallback for any channel not listed above

ANOMALY_KEY = ("Q4 2026", "APAC", "Outbound")  # (Quarter, Region, Lead_Source)


def load_leads(path):
    # keep_default_na=False stops pandas from reading the region "NA" as missing.
    df = pd.read_csv(path, keep_default_na=False, na_values=[""], parse_dates=["created_date"])
    periods = df["created_date"].dt.to_period("Q")
    df["Quarter"] = "Q" + periods.dt.quarter.astype(str) + " " + periods.dt.year.astype(str)
    return df


def load_quarters(path):
    with open(path, encoding="utf-8") as f:
        return list(dict.fromkeys(row["Quarter"] for row in json.load(f)))


def region_multipliers(regions, rng):
    """Spread regions evenly across 0.90-1.10, in a seeded random order."""
    if len(regions) == 1:
        return {regions[0]: 1.0}
    spread = np.linspace(1 - REGION_COST_SPREAD, 1 + REGION_COST_SPREAD, len(regions))
    return dict(zip(regions, rng.permutation(spread).round(3)))


def build_spend(df, quarters, rng):
    regions = sorted(df["region"].dropna().unique())
    sources = sorted(df["lead_source"].dropna().unique())
    for source in sources:
        if source not in BASE_CPL:
            print(f"Note: no CPL defined for '{source}', using default ${DEFAULT_CPL}")

    region_mult = region_multipliers(regions, rng)
    index = pd.MultiIndex.from_product([quarters, regions, sources],
                                       names=["Quarter", "Region", "Lead_Source"])
    spend = df.groupby(["Quarter", "region", "lead_source"]).size().reindex(index, fill_value=0)
    spend = spend.rename("Leads").reset_index()

    spend["CPL_Used"] = spend["Lead_Source"].map(BASE_CPL).fillna(DEFAULT_CPL).astype(int)
    noise = np.clip(rng.normal(NOISE_MEAN, NOISE_STD, len(spend)), 0.5, None)
    raw = spend["Leads"] * spend["CPL_Used"] * spend["Region"].map(region_mult) * noise
    spend["Spend"] = raw.round().astype(int)
    return spend, region_mult


def print_validation_summary(df, spend, region_mult):
    print(f"Rows: {len(spend)}")
    print(f"Total spend: ${spend['Spend'].sum():,}")
    print("Region cost multipliers: " + ", ".join(f"{r} x{m:.2f}" for r, m in region_mult.items()))

    by_quarter = spend.groupby(["Lead_Source", "Quarter"])[["Spend", "Leads"]].sum()
    by_quarter["CAC"] = by_quarter["Spend"] / by_quarter["Leads"]
    summary = by_quarter.groupby("Lead_Source")[["Spend", "CAC"]].mean()
    summary["CPL"] = spend.groupby("Lead_Source")["CPL_Used"].first()
    summary = summary.sort_values("CAC", ascending=False)

    print("\nAverage per quarter by channel:")
    print(f"  {'Lead_Source':<14}{'Avg Spend':>12}{'Avg CAC':>11}{'Base CPL':>11}")
    for source, row in summary.iterrows():
        print(f"  {source:<14}{'$' + format(row['Spend'], ',.0f'):>12}"
              f"{'$' + format(row['CAC'], ',.2f'):>11}{'$' + format(row['CPL'], ',.0f'):>11}")
    ordered = summary["CPL"].is_monotonic_decreasing
    print(f"  CAC ordering matches base CPL ranking: {'yes' if ordered else 'NO'}")

    quarter, region, source = ANOMALY_KEY
    row = spend[(spend["Quarter"] == quarter) & (spend["Region"] == region)
                & (spend["Lead_Source"] == source)]
    if row.empty or row["Leads"].iloc[0] == 0:
        print(f"\nNo leads found for {source} + {region} in {quarter}.")
        return
    cost, leads = int(row["Spend"].iloc[0]), int(row["Leads"].iloc[0])
    won = df[(df["Quarter"] == quarter) & (df["region"] == region)
             & (df["lead_source"] == source) & (df["current_stage"] == "Closed Won")]
    revenue = won["deal_value"].sum()

    print(f"\n{source} + {region}, {quarter}:")
    print(f"  Spend: ${cost:,} ({leads} leads)")
    print(f"  Same-quarter CAC: ${cost / leads:,.2f}")
    print(f"  Same-quarter ROI: {revenue / cost:.2f}x (${revenue:,.0f} closed-won revenue / spend)")
    print("WARNING: Same-quarter ROI for a recent quarter is understated because most of its leads "
          "haven't matured to Closed Won yet; the dashboard should use cohort-based ROI (spend in Q "
          "measured against the eventual revenue of leads created in Q, whenever it lands).")


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    data_dir = os.path.join(base_dir, "..", "data")
    rng = np.random.default_rng(SEED)

    df = load_leads(os.path.join(data_dir, "leads.csv"))
    quarters = load_quarters(os.path.join(data_dir, "forecast.json"))
    spend, region_mult = build_spend(df, quarters, rng)

    records = spend[["Quarter", "Region", "Lead_Source", "Spend", "CPL_Used"]].to_dict("records")
    with open(os.path.join(data_dir, "marketing_spend.json"), "w", encoding="utf-8") as f:
        json.dump(records, f, indent=2)

    print("Wrote data/marketing_spend.json")
    print_validation_summary(df, spend, region_mult)


if __name__ == "__main__":
    main()
