(function (root) {
  const TODAY = new Date("2026-12-28");
  const MS_PER_DAY = 1000 * 60 * 60 * 24;
  const RECENT_WINDOW_DAYS = 36;
  const DATA_WINDOW_DAYS = 180;
  const DEFAULT_ANOMALY_OPTIONS = {
    minRecentN: 15,
    minBaselineN: 20,
    minRelativeDropPct: 30,
  };
  const DOMINANT_LOST_REASON_MARGIN_PCT = 5;

  function hasDate(value) {
    return value != null && value !== "";
  }

  function daysAgo(dateString) {
    return Math.floor((TODAY - new Date(dateString)) / MS_PER_DAY);
  }

  function conversionRate(converted, total) {
    if (total === 0) return null;
    return (converted / total) * 100;
  }

  function formatPct(value) {
    return `${value.toFixed(1)}%`;
  }

  function uniqueSorted(values) {
    return [...new Set(values.filter(Boolean))].sort();
  }

  function sourceRegionPairs(leads) {
    const sources = uniqueSorted(leads.map((lead) => lead.lead_source));
    const regions = uniqueSorted(leads.map((lead) => lead.region));
    const pairs = [];

    sources.forEach((source) => {
      regions.forEach((region) => {
        pairs.push({ source, region });
      });
    });

    return pairs;
  }

  function leadsForPair(leads, source, region) {
    return leads.filter((lead) => lead.lead_source === source && lead.region === region);
  }

  function sqlOpportunityStats(leads) {
    const reachedSql = leads.filter((lead) => hasDate(lead.sql_date));
    const converted = reachedSql.filter((lead) => hasDate(lead.opportunity_date)).length;
    return {
      n: reachedSql.length,
      rate: conversionRate(converted, reachedSql.length),
    };
  }

  function erf(x) {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const a1 = 0.254829592;
    const a2 = -0.284496736;
    const a3 = 1.421413741;
    const a4 = -1.453152027;
    const a5 = 1.061405429;
    const p = 0.3275911;
    const t = 1 / (1 + p * ax);
    const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax));
    return sign * y;
  }

  function normalCdf(z) {
    return 0.5 * (1 + erf(z / Math.SQRT2));
  }

  function twoTailedPValue(z) {
    if (!Number.isFinite(z)) return 1;
    return Math.min(1, Math.max(0, 2 * (1 - normalCdf(Math.abs(z)))));
  }

  // Stored rates are percentages; the z-test uses the equivalent proportions.
  function twoProportionZTest(recentRate, recentN, baselineRate, baselineN) {
    const p1 = recentRate / 100;
    const p2 = baselineRate / 100;
    const x1 = Math.round(p1 * recentN);
    const x2 = Math.round(p2 * baselineN);
    const pooledP = (x1 + x2) / (recentN + baselineN);
    const se = Math.sqrt(pooledP * (1 - pooledP) * (1 / recentN + 1 / baselineN));
    const zScore = se === 0 ? 0 : (p1 - p2) / se;
    return { zScore, pValue: twoTailedPValue(zScore) };
  }

  function confidenceTier(pValue, recentN, correctedAlpha) {
    if (pValue < correctedAlpha && recentN >= 15) return "High";
    if (pValue >= 0.05) return "Low";
    return "Medium";
  }

  function detectRecencyAnomalies(leads, options = DEFAULT_ANOMALY_OPTIONS) {
    const settings = { ...DEFAULT_ANOMALY_OPTIONS, ...options };
    const anomalies = [];
    const pairs = sourceRegionPairs(leads);
    const totalTests = pairs.length;
    const correctedAlpha = totalTests ? 0.05 / totalTests : 0.05;

    pairs.forEach(({ source, region }) => {
      const pairLeads = leadsForPair(leads, source, region);
      const recentLeads = [];
      const baselineLeads = [];

      pairLeads.forEach((lead) => {
        if (!hasDate(lead.sql_date)) return;

        const ageDays = daysAgo(lead.sql_date);
        if (ageDays < 0 || ageDays >= DATA_WINDOW_DAYS) return;

        if (ageDays < RECENT_WINDOW_DAYS) {
          recentLeads.push(lead);
        } else {
          baselineLeads.push(lead);
        }
      });

      const recent = sqlOpportunityStats(recentLeads);
      const baseline = sqlOpportunityStats(baselineLeads);

      if (recent.n < settings.minRecentN) return;
      if (baseline.n < settings.minBaselineN) return;
      if (baseline.rate == null || baseline.rate <= 0) return;
      if (recent.rate == null) return;

      const relativeDropPct = ((baseline.rate - recent.rate) / baseline.rate) * 100;
      if (relativeDropPct < settings.minRelativeDropPct) return;

      const { zScore, pValue } = twoProportionZTest(recent.rate, recent.n, baseline.rate, baseline.n);

      anomalies.push({
        type: "anomaly",
        severity: "warning",
        source,
        region,
        recentRate: recent.rate,
        baselineRate: baseline.rate,
        recentN: recent.n,
        baselineN: baseline.n,
        relativeDropPct,
        pValue,
        zScore,
        correctedAlpha,
        confidenceTier: confidenceTier(pValue, recent.n, correctedAlpha),
        message:
          `${source} + ${region} SQL→Opportunity conversion fell to ${formatPct(recent.rate)} ` +
          `in the last 36 days (n=${recent.n}), down from a baseline of ${formatPct(baseline.rate)} ` +
          `(n=${baseline.n}) — a ${relativeDropPct.toFixed(1)}% relative drop.`,
      });
    });

    return anomalies.sort((a, b) => b.relativeDropPct - a.relativeDropPct);
  }

  function findTopPerformer(leads, minN = 30) {
    let best = null;

    sourceRegionPairs(leads).forEach(({ source, region }) => {
      const stats = sqlOpportunityStats(leadsForPair(leads, source, region));
      if (stats.n < minN || stats.rate == null) return;

      if (
        best == null ||
        stats.rate > best.rate ||
        (stats.rate === best.rate && stats.n > best.n)
      ) {
        best = { source, region, rate: stats.rate, n: stats.n };
      }
    });

    if (!best) return null;

    return {
      type: "top_performer",
      severity: "positive",
      source: best.source,
      region: best.region,
      rate: best.rate,
      n: best.n,
      message:
        `${best.source} + ${best.region} is the strongest-converting channel/region combination, ` +
        `with a ${formatPct(best.rate)} SQL→Opportunity rate (n=${best.n}).`,
    };
  }

  function lostReasonBreakdown(leads) {
    const lostLeads = leads.filter((lead) => lead.current_stage === "Closed Lost");
    const totalLost = lostLeads.length;
    const counts = {};

    lostLeads.forEach((lead) => {
      const reason = lead.lost_reason || "Unknown";
      counts[reason] = (counts[reason] || 0) + 1;
    });

    const reasons = Object.keys(counts)
      .map((reason) => ({
        reason,
        count: counts[reason],
        pct: totalLost === 0 ? 0 : (counts[reason] / totalLost) * 100,
      }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

    const leading = reasons[0];
    const runnerUp = reasons[1];
    const margin = leading && runnerUp ? leading.pct - runnerUp.pct : leading ? leading.pct : 0;
    const hasDominantReason = Boolean(leading) && (!runnerUp || margin >= DOMINANT_LOST_REASON_MARGIN_PCT);

    let message;
    if (!leading) {
      message = "No Closed Lost leads are available to summarize lost reasons.";
    } else if (hasDominantReason) {
      message = `The leading lost reason is ${leading.reason}, accounting for ${formatPct(leading.pct)} of Closed Lost leads.`;
    } else {
      const closeReasons = reasons.slice(0, 3);
      const named = closeReasons
        .map((item) => `${item.reason} ${formatPct(item.pct)}`)
        .join(", ");
      message = `There is no single dominant lost reason. The distribution is flat: ${named}.`;
    }

    return {
      type: "lost_reasons",
      severity: "info",
      reasons,
      hasDominantReason,
      message,
    };
  }

  const LOST_REASON_QUARTERS = [
    "Q1 2025",
    "Q2 2025",
    "Q3 2025",
    "Q4 2025",
    "Q1 2026",
    "Q2 2026",
    "Q3 2026",
    "Q4 2026",
  ];

  function parseInsightDate(value) {
    if (value == null || value === "") return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function quarterOfDate(date) {
    return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
  }

  function computeLostReasonTrend(leads) {
    const buckets = {};
    LOST_REASON_QUARTERS.forEach((quarter) => {
      buckets[quarter] = { totalLost: 0, counts: {} };
    });
    const allReasons = new Set();

    leads.forEach((lead) => {
      if (lead.current_stage !== "Closed Lost") return;
      const closed = parseInsightDate(lead.closed_date);
      if (!closed) return;
      const quarter = quarterOfDate(closed);
      if (!buckets[quarter]) return;

      const reason = lead.lost_reason || "Unknown";
      allReasons.add(reason);
      buckets[quarter].totalLost += 1;
      buckets[quarter].counts[reason] = (buckets[quarter].counts[reason] || 0) + 1;
    });

    const reasonOrder = [...allReasons].sort((a, b) => a.localeCompare(b));
    return LOST_REASON_QUARTERS.map((quarter) => {
      const { totalLost, counts } = buckets[quarter];
      const reasons = reasonOrder.map((reason) => {
        const count = counts[reason] || 0;
        return {
          reason,
          count,
          pct: totalLost === 0 ? 0 : (count / totalLost) * 100,
        };
      });
      return { quarter, totalLost, reasons };
    });
  }

  function generateInsights(leads) {
    const insights = detectRecencyAnomalies(leads);
    const topPerformer = findTopPerformer(leads);
    const lostReasons = lostReasonBreakdown(leads);

    if (topPerformer) {
      insights.push(topPerformer);
    }
    insights.push(lostReasons);

    return insights;
  }

  root.InsightEngine = {
    detectRecencyAnomalies,
    findTopPerformer,
    lostReasonBreakdown,
    computeLostReasonTrend,
    generateInsights,
  };
})(typeof window !== "undefined" ? window : globalThis);
