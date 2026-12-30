"""
Synthetic B2B lead-to-conversion dataset for the PayPal Sales Analytics Dashboard.

Models leads moving through: Lead -> MQL -> SQL -> Opportunity -> Proposal -> Closed Won,
with drop-off to Closed Lost possible at any stage.

A deliberate anomaly is planted: Outbound-sourced leads in APAC show a sharp
SQL -> Opportunity conversion drop in the final 6 weeks of the window, so the
dashboard's insight engine has a real signal to find later.
"""

import json
import os
import random
from datetime import date, timedelta

import numpy as np
import pandas as pd
from faker import Faker

fake = Faker()
random.seed(42)
np.random.seed(42)

N_LEADS = 32000  # ~44 leads/day, matching the original 8000 leads / 180 days
YEAR_DAYS = 365
WINDOW_DAYS = 2 * YEAR_DAYS  # two trailing 365-day periods: Current Year + Previous Year
ANOMALY_WINDOW_DAYS = 42
TODAY = date(2026, 12, 28)

YOY_GROWTH = 0.10            # Current Year volume runs ~10% above Previous Year
SEASONAL_AMPLITUDE = 0.12    # +/-12%: peaks at both ends of each year, dip in the middle

STAGES = ["Lead", "MQL", "SQL", "Opportunity", "Proposal", "Closed Won"]
STAGE_DATE_FIELD = {
    "MQL": "mql_date", "SQL": "sql_date", "Opportunity": "opportunity_date",
    "Proposal": "proposal_date", "Closed Won": "closed_date",
}

LEAD_SOURCES = {"Paid Search": 0.25, "Referral": 0.15, "Webinar": 0.20, "Outbound": 0.25, "Partner": 0.15}
SEGMENTS = {"SMB": 0.45, "Mid-Market": 0.35, "Enterprise": 0.20}
REGIONS = {"NA": 0.40, "EMEA": 0.30, "APAC": 0.20, "LATAM": 0.10}
SALES_REPS = [f"{fake.first_name()} {fake.last_name()[0]}." for _ in range(12)]
LOST_REASONS = ["Budget", "Competitor", "No response", "Timing", "No fit"]

BASE_ADVANCE_PROB = {"Lead": 0.55, "MQL": 0.50, "SQL": 0.45, "Opportunity": 0.55, "Proposal": 0.60}
SEGMENT_MODIFIER = {"SMB": 0.95, "Mid-Market": 1.0, "Enterprise": 1.1}
STAGE_DWELL_DAYS = {"Lead": (2, 6), "MQL": (3, 10), "SQL": (4, 10), "Opportunity": (7, 21), "Proposal": (5, 18)}

def build_daily_weights():
    """Probability of a lead being created on each day (index = days before TODAY)."""
    days_ago = np.arange(WINDOW_DAYS)
    day_in_year = days_ago % YEAR_DAYS
    seasonality = 1 + SEASONAL_AMPLITUDE * np.cos(2 * np.pi * day_in_year / YEAR_DAYS)
    growth = np.where(days_ago < YEAR_DAYS, 1 + YOY_GROWTH, 1.0)
    weights = seasonality * growth
    return weights / weights.sum()


DAILY_WEIGHTS = build_daily_weights()


def weighted_choice(options: dict):
    return np.random.choice(list(options.keys()), p=list(options.values()))


def generate_lead(lead_id: int) -> dict:
    created_date = TODAY - timedelta(days=int(np.random.choice(WINDOW_DAYS, p=DAILY_WEIGHTS)))
    source, segment, region = weighted_choice(LEAD_SOURCES), weighted_choice(SEGMENTS), weighted_choice(REGIONS)

    record = {
        "lead_id": f"L-{lead_id:05d}", "created_date": created_date.isoformat(),
        "lead_source": source, "segment": segment, "region": region,
        "sales_rep": random.choice(SALES_REPS),
        "mql_date": None, "sql_date": None, "opportunity_date": None,
        "proposal_date": None, "closed_date": None,
        "current_stage": "Lead", "deal_value": None, "lost_reason": None,
    }

    cursor_date = created_date
    days_left = (TODAY - created_date).days

    for i, stage in enumerate(STAGES[:-1]):
        next_stage = STAGES[i + 1]
        prob = BASE_ADVANCE_PROB[stage] * SEGMENT_MODIFIER[segment]

        # Anchored to TODAY, so the anomaly always sits in the most recent 42 days of the window.
        in_anomaly_window = (TODAY - created_date).days <= ANOMALY_WINDOW_DAYS
        if stage == "SQL" and source == "Outbound" and region == "APAC" and in_anomaly_window:
            prob *= 0.35  # planted anomaly

        prob = min(prob, 0.95)
        lo, hi = STAGE_DWELL_DAYS[stage]
        dwell = int(np.random.randint(lo, hi + 1))

        if days_left < dwell:
            break  # not enough time has passed — lead stays genuinely in-flight

        if np.random.random() > prob:
            record["current_stage"] = "Closed Lost"
            record["lost_reason"] = random.choice(LOST_REASONS)
            record["closed_date"] = (cursor_date + timedelta(days=dwell)).isoformat()
            break

        cursor_date += timedelta(days=dwell)
        days_left -= dwell
        record["current_stage"] = next_stage
        record[STAGE_DATE_FIELD[next_stage]] = cursor_date.isoformat()

        if next_stage == "Opportunity":
            base_value = {"SMB": 5000, "Mid-Market": 25000, "Enterprise": 90000}[segment]
            record["deal_value"] = int(np.random.normal(base_value, base_value * 0.3))

    return record


def sql_to_opp(subset):
    n = int(subset["sql_date"].notna().sum())
    converted = int(subset["opportunity_date"].notna().sum())
    return (converted / n if n else 0.0), n


def print_validation_summary(df):
    days_ago = (pd.Timestamp(TODAY) - pd.to_datetime(df["created_date"])).dt.days
    years = {
        "Previous Year": df[days_ago >= YEAR_DAYS],
        "Current Year": df[days_ago < YEAR_DAYS],
    }

    print("\n=== Validation summary ===")
    print(f"Total leads: {len(df)} ({df['created_date'].min()} to {df['created_date'].max()})")
    for name, subset in years.items():
        print(f"  {name}: {len(subset)}")
    growth = len(years["Current Year"]) / len(years["Previous Year"]) - 1
    print(f"  YoY volume growth: {growth:+.1%}")

    # Each 365-day year is split into 12 equal buckets; M1 = oldest, M12 = most recent.
    month_bucket = 11 - ((days_ago % YEAR_DAYS) * 12 // YEAR_DAYS)
    print("\nLeads per month (M1 = oldest, M12 = most recent):")
    print("  " + " " * 14 + "".join(f"{'M' + str(m + 1):>6}" for m in range(12)))
    for name, subset in years.items():
        counts = month_bucket[subset.index].value_counts().reindex(range(12), fill_value=0)
        print(f"  {name:<14}" + "".join(f"{c:>6}" for c in counts))

    print("\nFunnel conversion rates (stage to stage):")
    print(f"  {'':<24}" + "".join(f"{name:>15}" for name in years))
    reached = {}
    for name, subset in years.items():
        reached[name] = (
            [len(subset)]
            + [int(subset[f].notna().sum()) for f in ["mql_date", "sql_date", "opportunity_date", "proposal_date"]]
            + [int((subset["current_stage"] == "Closed Won").sum())]
        )
    for i in range(len(STAGES) - 1):
        label = f"{STAGES[i]} -> {STAGES[i + 1]}"
        print(f"  {label:<24}" + "".join(f"{r[i + 1] / r[i]:>15.1%}" for r in reached.values()))
    print(f"  {'Lead -> Closed Won':<24}" + "".join(f"{r[-1] / r[0]:>15.1%}" for r in reached.values()))

    # Recent leads are still in flight, which lowers raw Current Year rates.
    # Compare the same matured slice of each year to confirm the baseline is stable.
    max_cycle = sum(hi for _, hi in STAGE_DWELL_DAYS.values())
    matured = (days_ago % YEAR_DAYS) >= max_cycle
    matured_rates = []
    for subset in years.values():
        cohort = subset[matured[subset.index]]
        matured_rates.append((cohort["current_stage"] == "Closed Won").mean())
    print(f"  {'  (matured cohorts)':<24}" + "".join(f"{r:>15.1%}" for r in matured_rates))

    is_target = (df["lead_source"] == "Outbound") & (df["region"] == "APAC")
    in_window = days_ago <= ANOMALY_WINDOW_DAYS
    print("\nOutbound + APAC anomaly check (SQL -> Opportunity):")
    checks = {
        f"Outbound+APAC, last {ANOMALY_WINDOW_DAYS} days": is_target & in_window,
        "Outbound+APAC, before that": is_target & ~in_window,
        f"All others, last {ANOMALY_WINDOW_DAYS} days": ~is_target & in_window,
    }
    for label, mask in checks.items():
        rate, n = sql_to_opp(df[mask])
        print(f"  {label:<30} {rate:>6.1%} (n={n})")


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    out_dir = os.path.join(base_dir, "..", "data")

    leads = [generate_lead(i + 1) for i in range(N_LEADS)]
    df = pd.DataFrame(leads)

    df.to_csv(os.path.join(out_dir, "leads.csv"), index=False)
    with open(os.path.join(out_dir, "leads.json"), "w") as f:
        json.dump(leads, f, indent=2)

    print(f"Generated {len(leads)} leads.")
    print(df["current_stage"].value_counts())

    print("\nReached-stage counts (cumulative funnel):")
    print(f"  Lead:        {len(df)}")
    for field in ["mql_date", "sql_date", "opportunity_date", "proposal_date"]:
        print(f"  {field}: {df[field].notna().sum()}")
    resolved = df[df['current_stage'].isin(['Closed Won', 'Closed Lost'])]
    win_rate = (resolved['current_stage'] == 'Closed Won').sum() / len(resolved)
    print(f"  Closed Won:  {(df['current_stage'] == 'Closed Won').sum()}")
    print(f"Win rate among resolved leads: {win_rate:.2%}")

    print_validation_summary(df)


if __name__ == "__main__":
    main()