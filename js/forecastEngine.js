(function (root) {
  const TODAY = new Date("2026-12-28");
  const MS_PER_DAY = 1000 * 60 * 60 * 24;
  const GLOBAL = "Global";
  const QUARTERS = ["Q1 2025", "Q2 2025", "Q3 2025", "Q4 2025", "Q1 2026", "Q2 2026", "Q3 2026", "Q4 2026"];
  const METRICS = ["Leads", "MQL", "SQL", "Opportunity", "Proposal", "ClosedWon", "Revenue"];

  // Stage-completion dates for the late funnel; Lost deals also carry a closed_date.
  const METRIC_RULES = {
    Leads: (lead) => lead.created_date,
    MQL: (lead) => (lead.mql_date ? lead.created_date : null),
    SQL: (lead) => (lead.sql_date ? lead.created_date : null),
    Opportunity: (lead) => lead.opportunity_date,
    Proposal: (lead) => lead.proposal_date,
    ClosedWon: (lead) => (lead.current_stage === "Closed Won" ? lead.closed_date : null),
    Revenue: (lead) => (lead.current_stage === "Closed Won" ? lead.closed_date : null),
  };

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

  function priorYearQuarter(label) {
    const [q, year] = label.split(" ");
    return `${q} ${Number(year) - 1}`;
  }

  function isoDate(date) {
    return date.toISOString().slice(0, 10);
  }

  function ratio(part, whole) {
    return whole ? (part / whole) * 100 : null;
  }

  function emptyMetrics() {
    return Object.fromEntries(METRICS.map((metric) => [metric, 0]));
  }

  function computeQuarterlyActuals(leads) {
    const actuals = {};
    QUARTERS.forEach((quarter) => {
      actuals[quarter] = { [GLOBAL]: emptyMetrics() };
    });

    function bucket(lead) {
      const region = lead.region;
      METRICS.forEach((metric) => {
        const date = parseDate(METRIC_RULES[metric](lead));
        if (!date) return;
        const quarter = quarterOf(date);
        if (!actuals[quarter]) return;
        if (!actuals[quarter][region]) actuals[quarter][region] = emptyMetrics();
        const value = metric === "Revenue" ? Number(lead.deal_value) || 0 : 1;
        actuals[quarter][region][metric] += value;
        actuals[quarter][GLOBAL][metric] += value;
      });
    }

    leads.forEach(bucket);
    return actuals;
  }

  function computeITF(leads, forecastData) {
    const actuals = computeQuarterlyActuals(leads);
    return forecastData.map((forecast) => {
      const quarterActuals = actuals[forecast.Quarter] || {};
      const actual = quarterActuals[forecast.Region] || emptyMetrics();
      const row = { Quarter: forecast.Quarter, Region: forecast.Region, actual: {}, forecast: {}, itf: {} };
      METRICS.forEach((metric) => {
        const target = Number(forecast[`Forecast_${metric}`]) || 0;
        row.actual[metric] = actual[metric];
        row.forecast[metric] = target;
        row.itf[metric] = ratio(actual[metric], target);
      });
      return row;
    });
  }

  function computeITPY(leads) {
    const actuals = computeQuarterlyActuals(leads);
    const rows = [];
    QUARTERS.filter((quarter) => actuals[priorYearQuarter(quarter)]).forEach((quarter) => {
      const prior = priorYearQuarter(quarter);
      Object.keys(actuals[quarter]).forEach((region) => {
        const current = actuals[quarter][region];
        const previous = actuals[prior][region] || emptyMetrics();
        const row = {
          Quarter: quarter,
          Region: region,
          PriorQuarter: prior,
          actual: { ...current },
          priorActual: { ...previous },
          itpy: {},
        };
        METRICS.forEach((metric) => {
          row.itpy[metric] = ratio(current[metric], previous[metric]);
        });
        rows.push(row);
      });
    });
    return rows;
  }

  function computePacing(leads, forecastData, asOfDate = TODAY) {
    const asOf = asOfDate instanceof Date ? asOfDate : parseDate(asOfDate);
    const quarter = QUARTERS.find((label) => {
      const { start, end } = quarterBounds(label);
      return asOf >= start && asOf <= end;
    });
    if (!quarter || !asOf) return { Quarter: null, rows: [] };

    const { start, end } = quarterBounds(quarter);
    const totalDays = (end - start) / MS_PER_DAY + 1;
    const elapsedDays = Math.min(totalDays, Math.max(0, (asOf - start) / MS_PER_DAY + 1));
    const elapsedFraction = elapsedDays / totalDays;

    const actualToDate = {};
    leads.forEach((lead) => {
      METRICS.forEach((metric) => {
        const date = parseDate(METRIC_RULES[metric](lead));
        if (!date || date < start || date > asOf) return;
        [lead.region, GLOBAL].forEach((region) => {
          if (!actualToDate[region]) actualToDate[region] = emptyMetrics();
          actualToDate[region][metric] += metric === "Revenue" ? Number(lead.deal_value) || 0 : 1;
        });
      });
    });

    const rows = forecastData
      .filter((forecast) => forecast.Quarter === quarter)
      .map((forecast) => {
        const actual = actualToDate[forecast.Region] || emptyMetrics();
        const row = { Quarter: quarter, Region: forecast.Region, actualToDate: {}, proratedForecast: {}, pacing: {} };
        METRICS.forEach((metric) => {
          const prorated = (Number(forecast[`Forecast_${metric}`]) || 0) * elapsedFraction;
          row.actualToDate[metric] = actual[metric];
          row.proratedForecast[metric] = prorated;
          row.pacing[metric] = ratio(actual[metric], prorated);
        });
        return row;
      });

    return {
      Quarter: quarter,
      asOfDate: isoDate(asOf),
      elapsedDays,
      totalDays,
      elapsedFraction,
      rows,
    };
  }

  function isoWeekStart(date) {
    const start = new Date(date);
    const weekday = (start.getUTCDay() + 6) % 7; // Monday = 0
    start.setUTCDate(start.getUTCDate() - weekday);
    return start;
  }

  function computeTrend(leads, periodOf, changeSuffix) {
    const periods = new Map();
    function bucket(key) {
      if (!periods.has(key)) periods.set(key, { periodLabel: key, leadVolume: 0, sql: 0, opportunities: 0 });
      return periods.get(key);
    }

    leads.forEach((lead) => {
      const created = parseDate(lead.created_date);
      if (created) bucket(periodOf(created)).leadVolume += 1;

      const sqlDate = parseDate(lead.sql_date);
      if (sqlDate) {
        const period = bucket(periodOf(sqlDate));
        period.sql += 1;
        if (lead.opportunity_date) period.opportunities += 1;
      }
    });

    const ordered = [...periods.values()].sort((a, b) => (a.periodLabel < b.periodLabel ? -1 : 1));
    return ordered.map((period, i) => {
      const rate = period.sql ? (period.opportunities / period.sql) * 100 : null;
      const prev = i > 0 ? ordered[i - 1] : null;
      const prevRate = prev && prev.sql ? (prev.opportunities / prev.sql) * 100 : null;
      return {
        periodLabel: period.periodLabel,
        leadVolume: period.leadVolume,
        conversionRate: rate,
        [`leadVolume${changeSuffix}Pct`]: prev && prev.leadVolume ? ((period.leadVolume - prev.leadVolume) / prev.leadVolume) * 100 : null,
        [`conversionRate${changeSuffix}Pct`]: rate != null && prevRate ? ((rate - prevRate) / prevRate) * 100 : null,
      };
    });
  }

  function computeWoWTrend(leads) {
    return computeTrend(leads, (date) => isoDate(isoWeekStart(date)), "WoW");
  }

  function computeMoMTrend(leads) {
    return computeTrend(leads, (date) => isoDate(date).slice(0, 7), "MoM");
  }

  function computeLeadVelocityRate(leads) {
    const months = new Map();

    leads.forEach((lead) => {
      const mqlDate = parseDate(lead.mql_date);
      if (!mqlDate) return;
      const periodLabel = isoDate(mqlDate).slice(0, 7);
      months.set(periodLabel, (months.get(periodLabel) || 0) + 1);
    });

    const ordered = [...months.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return ordered.map(([periodLabel, mqlCount], index) => {
      const previousCount = index > 0 ? ordered[index - 1][1] : null;
      const lvrPercent =
        previousCount ? ((mqlCount - previousCount) / previousCount) * 100 : null;
      return { periodLabel, mqlCount, lvrPercent };
    });
  }

  function computeForecastAccuracy(leads, forecastData) {
    const regionRows = computeITF(leads, forecastData).filter((row) => row.Region !== GLOBAL);
    let worstMiss = null;

    const metrics = METRICS.map((metric) => {
      const errors = [];
      let excludedZeroActualCount = 0;

      regionRows.forEach((row) => {
        const actual = row.actual[metric];
        const forecast = row.forecast[metric];
        if (actual === 0) {
          excludedZeroActualCount += 1;
          return;
        }
        const absPercentError = (Math.abs(actual - forecast) / actual) * 100;
        errors.push(absPercentError);
        if (!worstMiss || absPercentError > worstMiss.absPercentError) {
          worstMiss = {
            metric,
            quarter: row.Quarter,
            region: row.Region,
            actual,
            forecast,
            absPercentError,
          };
        }
      });

      return {
        metric,
        mape: errors.length ? errors.reduce((sum, value) => sum + value, 0) / errors.length : null,
        excludedZeroActualCount,
      };
    });

    metrics.worstMiss = worstMiss;
    return metrics;
  }

  function quarterChronoKey(label) {
    const match = /^Q([1-4])\s+(\d{4})$/.exec(String(label || ""));
    if (!match) return Number.NEGATIVE_INFINITY;
    return Number(match[2]) * 4 + Number(match[1]);
  }

  function latestForecastQuarter(forecastData) {
    const quarters = [...new Set((forecastData || []).map((row) => row.Quarter).filter(Boolean))];
    if (!quarters.length) return null;
    return quarters.sort((a, b) => quarterChronoKey(a) - quarterChronoKey(b))[quarters.length - 1];
  }

  function computePipelineCoverage(leads, forecastData) {
    const quarter = latestForecastQuarter(forecastData);
    const targetRow = (forecastData || []).find((row) => row.Quarter === quarter && row.Region === GLOBAL);
    const quarterRevenueTarget = Number(targetRow?.Forecast_Revenue) || 0;
    const bounds = quarter ? quarterBounds(quarter) : null;

    const openPipelineValue = leads
      .filter(
        (lead) =>
          (lead.current_stage === "Opportunity" || lead.current_stage === "Proposal") &&
          lead.deal_value != null
      )
      .reduce((sum, lead) => sum + Number(lead.deal_value), 0);

    const closedWonRevenueQTD = leads
      .filter((lead) => {
        if (lead.current_stage !== "Closed Won" || lead.deal_value == null || !bounds) return false;
        const closed = parseDate(lead.closed_date);
        return Boolean(closed && closed >= bounds.start && closed <= bounds.end);
      })
      .reduce((sum, lead) => sum + Number(lead.deal_value), 0);

    const remainingRaw = quarterRevenueTarget - closedWonRevenueQTD;
    const isQuotaExceeded = remainingRaw <= 0;
    const remainingQuota = isQuotaExceeded ? 0 : remainingRaw;
    const coverageRatio = isQuotaExceeded ? null : Math.round((openPipelineValue / remainingQuota) * 100) / 100;

    return {
      quarter,
      openPipelineValue,
      closedWonRevenueQTD,
      quarterRevenueTarget,
      remainingQuota,
      coverageRatio,
      isQuotaExceeded,
    };
  }

  const AGING_BUCKETS = ["0-30 days", "31-60 days", "61-90 days", "90+ days"];

  function agingBucket(ageDays) {
    if (ageDays <= 30) return "0-30 days";
    if (ageDays <= 60) return "31-60 days";
    if (ageDays <= 90) return "61-90 days";
    return "90+ days";
  }

  function computeOpportunityAging(leads) {
    const totals = Object.fromEntries(
      AGING_BUCKETS.map((bucket) => [bucket, { bucket, count: 0, totalValue: 0 }])
    );
    let openCount = 0;
    let openValue = 0;

    (leads || []).forEach((lead) => {
      if (lead.current_stage !== "Opportunity" && lead.current_stage !== "Proposal") return;
      const created = parseDate(lead.created_date);
      if (!created) return;
      const ageDays = Math.max(0, Math.floor((TODAY - created) / MS_PER_DAY));
      const bucket = agingBucket(ageDays);
      const value = Number(lead.deal_value) || 0;
      totals[bucket].count += 1;
      totals[bucket].totalValue += value;
      openCount += 1;
      openValue += value;
    });

    const buckets = AGING_BUCKETS.map((bucket) => {
      const row = totals[bucket];
      return {
        bucket: row.bucket,
        count: row.count,
        totalValue: row.totalValue,
        avgValue: row.count ? row.totalValue / row.count : null,
      };
    });

    const stale = buckets[buckets.length - 1];
    return {
      buckets,
      staleCount: stale.count,
      staleValue: stale.totalValue,
      stalePercentOfCount: openCount ? (stale.count / openCount) * 100 : 0,
      stalePercentOfValue: openValue ? (stale.totalValue / openValue) * 100 : 0,
    };
  }

  function fmt(value, digits = 1) {
    return value == null ? "n/a" : `${value.toFixed(digits)}%`;
  }

  function findRow(rows, quarter, region) {
    return rows.find((row) => row.Quarter === quarter && row.Region === region);
  }

  // Prints the requested sanity checks; call from the console once data is loaded.
  function logValidation(leads, forecastData) {
    const late = ["Opportunity", "Proposal", "ClosedWon", "Revenue"];

    console.log("ForecastEngine validation");
    const itf = findRow(computeITF(leads, forecastData), "Q4 2026", "APAC");
    console.log("a. ITF, APAC Q4 2026");
    console.table(late.map((m) => ({ metric: m, actual: itf.actual[m], forecast: itf.forecast[m], ITF: fmt(itf.itf[m]) })));

    const itpy = findRow(computeITPY(leads), "Q4 2026", "APAC");
    console.log("b. ITPY, APAC Q4 2026 vs Q4 2025");
    console.table(late.map((m) => ({ metric: m, "Q4 2025": itpy.priorActual[m], "Q4 2026": itpy.actual[m], ITPY: fmt(itpy.itpy[m]) })));

    const pacing = computePacing(leads, forecastData, "2026-11-15");
    const global = pacing.rows.find((row) => row.Region === GLOBAL);
    console.log(`c. Pacing, Global, as of ${pacing.asOfDate} (${pacing.elapsedDays}/${pacing.totalDays} days)`);
    console.table(["Leads", "Revenue"].map((m) => ({
      metric: m,
      actualToDate: global.actualToDate[m],
      proratedForecast: Math.round(global.proratedForecast[m]),
      pacing: fmt(global.pacing[m]),
    })));

    const mom = computeMoMTrend(leads).slice(-4);
    console.log("d. Last 4 months (MoM)");
    console.table(mom);
    return mom;
  }

  root.ForecastEngine = {
    TODAY,
    QUARTERS,
    METRICS,
    computeQuarterlyActuals,
    computeITF,
    computeITPY,
    computePacing,
    computeWoWTrend,
    computeMoMTrend,
    computeLeadVelocityRate,
    computeForecastAccuracy,
    computePipelineCoverage,
    computeOpportunityAging,
    logValidation,
  };
})(typeof window !== "undefined" ? window : globalThis);
