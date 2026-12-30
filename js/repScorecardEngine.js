(function (root) {
  function hasOwner(lead) {
    return lead.owner != null && lead.owner !== "";
  }

  function hasDate(value) {
    return value != null && value !== "";
  }

  function ratePercent(converted, total) {
    if (total === 0) return null;
    return (converted / total) * 100;
  }

  function regionFromOwner(owner) {
    return String(owner).split("-")[0] || "";
  }

  function computeRepScorecard(leads) {
    const groups = new Map();

    leads.forEach((lead) => {
      if (!hasOwner(lead)) return;
      const owner = lead.owner;
      if (!groups.has(owner)) groups.set(owner, []);
      groups.get(owner).push(lead);
    });

    const rows = [];
    groups.forEach((owned, owner) => {
      const reachedSql = owned.filter((lead) => hasDate(lead.sql_date));
      const reachedOpportunity = reachedSql.filter((lead) => hasDate(lead.opportunity_date));
      const closed = owned.filter(
        (lead) => lead.current_stage === "Closed Won" || lead.current_stage === "Closed Lost"
      );
      const won = closed.filter((lead) => lead.current_stage === "Closed Won");
      const closedWonRevenue = won.reduce((sum, lead) => sum + (Number(lead.deal_value) || 0), 0);

      rows.push({
        owner,
        region: regionFromOwner(owner),
        leadsOwned: owned.length,
        sqlToOpportunityRate: ratePercent(reachedOpportunity.length, reachedSql.length),
        sqlCount: reachedSql.length,
        winRate: ratePercent(won.length, closed.length),
        closedCount: closed.length,
        wonCount: won.length,
        closedWonRevenue,
      });
    });

    return rows.sort((a, b) => {
      const aRate = a.winRate == null ? -1 : a.winRate;
      const bRate = b.winRate == null ? -1 : b.winRate;
      if (bRate !== aRate) return bRate - aRate;
      return a.owner.localeCompare(b.owner);
    });
  }

  root.RepScorecardEngine = {
    computeRepScorecard,
  };
})(typeof window !== "undefined" ? window : globalThis);
