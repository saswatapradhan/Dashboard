(function (root) {
  const TODAY = new Date("2026-12-28");
  const MS_PER_DAY = 1000 * 60 * 60 * 24;
  const MATURITY_DAYS = 90;
  const EARLIER_SAME_QUARTER_ROI_OUTBOUND_APAC_Q4_2026 = 2.9;

  // Date-only strings are read as UTC midnight, matching how TODAY is parsed.
  function parseDate(value) {
    if (value == null || value === "") return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function quarterOf(date) {
    return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
  }

  function quarterBounds(label) {
    const [q, year] = label.split(" ").map((part, i) => (i === 0 ? Number(part.slice(1)) : Number(part)));
    return {
      start: new Date(Date.UTC(year, (q - 1) * 3, 1)),
      end: new Date(Date.UTC(year, q * 3, 0)),
    };
  }

  function daysSinceQuarterEnd(quarter) {
    const { end } = quarterBounds(quarter);
    return Math.floor((TODAY - end) / MS_PER_DAY);
  }

  function isQuarterMature(quarter) {
    return daysSinceQuarterEnd(quarter) >= MATURITY_DAYS;
  }

  function isClosedWon(lead) {
    return lead.current_stage === "Closed Won" && lead.closed_date != null && lead.closed_date !== "";
  }

  function channelKey(quarter, region, source) {
    return `${quarter}|${region}|${source}`;
  }

  function emptyBucket() {
    return { leadsCreated: 0, cohortRevenue: 0 };
  }

  function bucketLeads(leads) {
    const buckets = new Map();

    leads.forEach((lead) => {
      const created = parseDate(lead.created_date);
      if (!created) return;
      const key = channelKey(quarterOf(created), lead.region, lead.lead_source);
      if (!buckets.has(key)) buckets.set(key, emptyBucket());
      const bucket = buckets.get(key);
      bucket.leadsCreated += 1;
      if (isClosedWon(lead)) {
        bucket.cohortRevenue += Number(lead.deal_value) || 0;
      }
    });

    return buckets;
  }

  function ratioOrNull(numerator, denominator) {
    return denominator ? numerator / denominator : null;
  }

  function computeChannelPerformance(leads, spendData) {
    const buckets = bucketLeads(leads);

    return spendData.map((spendRow) => {
      const quarter = spendRow.Quarter;
      const region = spendRow.Region;
      const source = spendRow.Lead_Source;
      const spend = Number(spendRow.Spend) || 0;
      const bucket = buckets.get(channelKey(quarter, region, source)) || emptyBucket();
      const leadsCreated = bucket.leadsCreated;
      const cohortRevenue = bucket.cohortRevenue;

      return {
        Quarter: quarter,
        Region: region,
        Lead_Source: source,
        Spend: spend,
        leadsCreated,
        CAC: ratioOrNull(spend, leadsCreated),
        cohortRevenue,
        cohortROI: ratioOrNull(cohortRevenue, spend),
        isMature: isQuarterMature(quarter),
      };
    });
  }

  function computeChannelSummary(leads, spendData) {
    const performance = computeChannelPerformance(leads, spendData);
    const bySource = new Map();

    performance.forEach((row) => {
      if (!bySource.has(row.Lead_Source)) {
        bySource.set(row.Lead_Source, {
          Lead_Source: row.Lead_Source,
          Spend: 0,
          leadsCreated: 0,
          matureSpend: 0,
          cohortRevenue: 0,
        });
      }
      const summary = bySource.get(row.Lead_Source);
      summary.Spend += row.Spend;
      summary.leadsCreated += row.leadsCreated;
      if (row.isMature) {
        summary.matureSpend += row.Spend;
        summary.cohortRevenue += row.cohortRevenue;
      }
    });

    return [...bySource.values()].map((row) => ({
      Lead_Source: row.Lead_Source,
      Spend: row.Spend,
      leadsCreated: row.leadsCreated,
      CAC: ratioOrNull(row.Spend, row.leadsCreated),
      matureSpend: row.matureSpend,
      cohortRevenue: row.cohortRevenue,
      cohortROI: ratioOrNull(row.cohortRevenue, row.matureSpend),
    }));
  }

  function findPerformanceRow(rows, quarter, region, source) {
    return rows.find(
      (row) => row.Quarter === quarter && row.Region === region && row.Lead_Source === source
    );
  }

  function formatRoi(value) {
    return value == null || !Number.isFinite(value) ? "n/a" : `${value.toFixed(2)}x`;
  }

  function logValidation(leads, spendData) {
    const performance = computeChannelPerformance(leads, spendData);
    const summary = computeChannelSummary(leads, spendData);
    const recent = findPerformanceRow(performance, "Q4 2026", "APAC", "Outbound");
    const mature = findPerformanceRow(performance, "Q2 2025", "APAC", "Outbound");

    console.log("CacRoiEngine validation");

    console.log("a. Outbound + APAC, Q4 2026");
    console.table([
      {
        Spend: recent.Spend,
        leadsCreated: recent.leadsCreated,
        CAC: recent.CAC,
        cohortRevenue: recent.cohortRevenue,
        cohortROI: recent.cohortROI,
        isMature: recent.isMature,
      },
    ]);
    if (!recent.isMature) {
      console.log("cohort still immature, ROI not yet meaningful.");
    }

    console.log("b. Outbound + APAC, Q2 2025");
    console.table([
      {
        Spend: mature.Spend,
        leadsCreated: mature.leadsCreated,
        CAC: mature.CAC,
        cohortRevenue: mature.cohortRevenue,
        cohortROI: mature.cohortROI,
        isMature: mature.isMature,
      },
    ]);

    const summaryByRoi = [...summary].sort((a, b) => (b.cohortROI || 0) - (a.cohortROI || 0));
    const cacOrder = [...summary].sort((a, b) => (b.CAC || 0) - (a.CAC || 0)).map((row) => row.Lead_Source);
    const roiOrder = summaryByRoi.map((row) => row.Lead_Source);
    console.log("c. Channel summary, sorted by cohortROI descending (mature quarters only)");
    console.table(
      summaryByRoi.map((row) => ({
        Lead_Source: row.Lead_Source,
        Spend: row.Spend,
        leadsCreated: row.leadsCreated,
        CAC: row.CAC,
        matureSpend: row.matureSpend,
        cohortRevenue: row.cohortRevenue,
        cohortROI: row.cohortROI,
      }))
    );
    console.log(`CAC order (high to low): ${cacOrder.join(" > ")}`);
    console.log(`ROI order (high to low): ${roiOrder.join(" > ")}`);
    console.log(
      cacOrder.join("|") === roiOrder.join("|")
        ? "ROI ordering matches CAC ordering."
        : "ROI ordering differs from CAC ordering."
    );

    // Independent same-quarter bucket: Closed Won revenue whose closed_date falls in Q4 2026,
    // regardless of created_date. This is not the cohortRevenue figure from check (a).
    const earlierRevenue = leads.reduce((sum, lead) => {
      const closed = parseDate(lead.closed_date);
      if (
        !closed ||
        quarterOf(closed) !== "Q4 2026" ||
        lead.region !== "APAC" ||
        lead.lead_source !== "Outbound" ||
        lead.current_stage !== "Closed Won"
      ) {
        return sum;
      }
      return sum + (Number(lead.deal_value) || 0);
    }, 0);
    const earlierSameQuarterRoi = ratioOrNull(earlierRevenue, recent.Spend);

    console.log("d. Outbound + APAC, Q4 2026: earlier same-quarter ROI vs cohort ROI");
    console.table([
      {
        metric: "Earlier same-quarter ROI",
        revenue: earlierRevenue,
        roi: earlierSameQuarterRoi,
        formatted: formatRoi(earlierSameQuarterRoi),
        previouslyReported: formatRoi(EARLIER_SAME_QUARTER_ROI_OUTBOUND_APAC_Q4_2026),
      },
      {
        metric: "Cohort ROI (immature)",
        revenue: recent.cohortRevenue,
        roi: recent.cohortROI,
        formatted: formatRoi(recent.cohortROI),
        previouslyReported: "n/a",
      },
    ]);
    console.log(
      `Same-quarter ROI ${formatRoi(earlierSameQuarterRoi)} vs cohort ROI ${formatRoi(recent.cohortROI)}; isMature=${recent.isMature}.`
    );

    return { performance, summary, recent, mature };
  }

  root.CacRoiEngine = {
    TODAY,
    MATURITY_DAYS,
    computeChannelPerformance,
    computeChannelSummary,
    logValidation,
  };
})(typeof window !== "undefined" ? window : globalThis);
