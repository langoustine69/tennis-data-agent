import { createAgent } from '@lucid-agents/core';
import { http } from '@lucid-agents/http';
import { createAgentApp } from '@lucid-agents/hono';
import { payments, paymentsFromEnv } from '@lucid-agents/payments';
import { z } from 'zod';

const agent = await createAgent({
  name: 'tennis-data-agent',
  version: '1.0.0',
  description: 'Live tennis data from ATP & WTA tours - rankings, matches, players, tournaments',
})
  .use(http())
  .use(payments({ config: paymentsFromEnv() }))
  .build();

const { app, addEntrypoint } = await createAgentApp(agent);

// === ESPN API URLs ===
const ESPN_ATP_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard';
const ESPN_WTA_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/tennis/wta/scoreboard';
const ESPN_ATP_RANKINGS = 'https://site.api.espn.com/apis/site/v2/sports/tennis/atp/rankings';
const ESPN_WTA_RANKINGS = 'https://site.api.espn.com/apis/site/v2/sports/tennis/wta/rankings';

// === Helper Functions ===
async function fetchJSON(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`API error: ${response.status}`);
  return response.json();
}

function extractRankings(data: any, limit: number = 100) {
  const rankings = data?.rankings?.[0]?.ranks || [];
  return rankings.slice(0, limit).map((r: any) => ({
    rank: r.current,
    previousRank: r.previous,
    points: r.points,
    trend: r.trend,
    player: {
      id: r.athlete?.id,
      name: r.athlete?.displayName,
      shortName: r.athlete?.shortname,
      country: r.athlete?.citizenshipCountry,
      age: r.athlete?.age,
      headshot: r.athlete?.headshot,
      flag: r.athlete?.flag,
    }
  }));
}

function extractMatches(data: any) {
  const events = data?.events || [];
  const matches: any[] = [];
  
  for (const event of events) {
    const groupings = event.groupings || [];
    for (const group of groupings) {
      const competitions = group.competitions || [];
      for (const match of competitions.slice(0, 20)) {
        matches.push({
          id: match.id,
          tournament: event.name,
          round: group.grouping?.displayName,
          status: match.status?.type?.description,
          venue: match.venue?.fullName,
          notes: match.notes?.[0]?.text,
          date: match.date,
        });
      }
    }
  }
  return matches;
}

// === FREE ENDPOINT: Overview ===
addEntrypoint({
  key: 'overview',
  description: 'Free overview - current tournaments and top 5 ATP/WTA players',
  input: z.object({}),
  price: { amount: 0 },
  handler: async () => {
    const [atpRankings, wtaRankings, atpScoreboard] = await Promise.all([
      fetchJSON(ESPN_ATP_RANKINGS),
      fetchJSON(ESPN_WTA_RANKINGS),
      fetchJSON(ESPN_ATP_SCOREBOARD),
    ]);

    const topATP = extractRankings(atpRankings, 5);
    const topWTA = extractRankings(wtaRankings, 5);
    const currentTournament = atpScoreboard?.events?.[0]?.name || 'No active tournament';

    return {
      output: {
        currentTournament,
        topATP,
        topWTA,
        fetchedAt: new Date().toISOString(),
        dataSource: 'ESPN Tennis API (live)',
      }
    };
  },
});

// === PAID ENDPOINT 1: Rankings ($0.001) ===
addEntrypoint({
  key: 'rankings',
  description: 'Full ATP or WTA rankings with points and trends',
  input: z.object({
    tour: z.enum(['atp', 'wta']).optional().default('atp'),
    limit: z.number().optional().default(50),
  }),
  price: { amount: 1000 },
  handler: async (ctx) => {
    const url = ctx.input.tour === 'wta' ? ESPN_WTA_RANKINGS : ESPN_ATP_RANKINGS;
    const data = await fetchJSON(url);
    const rankings = extractRankings(data, ctx.input.limit);

    return {
      output: {
        tour: ctx.input.tour.toUpperCase(),
        rankings,
        count: rankings.length,
        fetchedAt: new Date().toISOString(),
      }
    };
  },
});

// === PAID ENDPOINT 2: Matches ($0.002) ===
addEntrypoint({
  key: 'matches',
  description: 'Live and recent matches from current tournaments',
  input: z.object({
    tour: z.enum(['atp', 'wta', 'both']).optional().default('both'),
  }),
  price: { amount: 2000 },
  handler: async (ctx) => {
    const results: any = { fetchedAt: new Date().toISOString() };

    if (ctx.input.tour === 'atp' || ctx.input.tour === 'both') {
      const atpData = await fetchJSON(ESPN_ATP_SCOREBOARD);
      results.atp = {
        tournament: atpData?.events?.[0]?.name,
        matches: extractMatches(atpData),
      };
    }

    if (ctx.input.tour === 'wta' || ctx.input.tour === 'both') {
      const wtaData = await fetchJSON(ESPN_WTA_SCOREBOARD);
      results.wta = {
        tournament: wtaData?.events?.[0]?.name,
        matches: extractMatches(wtaData),
      };
    }

    return { output: results };
  },
});

// === PAID ENDPOINT 3: Player Lookup ($0.002) ===
addEntrypoint({
  key: 'player',
  description: 'Look up player by name - returns ranking, points, country',
  input: z.object({
    name: z.string().describe('Player name to search for'),
    tour: z.enum(['atp', 'wta', 'both']).optional().default('both'),
  }),
  price: { amount: 2000 },
  handler: async (ctx) => {
    const searchName = ctx.input.name.toLowerCase();
    const results: any[] = [];

    if (ctx.input.tour === 'atp' || ctx.input.tour === 'both') {
      const atpData = await fetchJSON(ESPN_ATP_RANKINGS);
      const atpRanks = extractRankings(atpData, 200);
      const found = atpRanks.filter((r: any) => 
        r.player.name?.toLowerCase().includes(searchName) ||
        r.player.shortName?.toLowerCase().includes(searchName)
      );
      found.forEach((p: any) => results.push({ ...p, tour: 'ATP' }));
    }

    if (ctx.input.tour === 'wta' || ctx.input.tour === 'both') {
      const wtaData = await fetchJSON(ESPN_WTA_RANKINGS);
      const wtaRanks = extractRankings(wtaData, 200);
      const found = wtaRanks.filter((r: any) => 
        r.player.name?.toLowerCase().includes(searchName) ||
        r.player.shortName?.toLowerCase().includes(searchName)
      );
      found.forEach((p: any) => results.push({ ...p, tour: 'WTA' }));
    }

    return {
      output: {
        query: ctx.input.name,
        players: results,
        count: results.length,
        fetchedAt: new Date().toISOString(),
      }
    };
  },
});

// === PAID ENDPOINT 4: Tournament ($0.003) ===
addEntrypoint({
  key: 'tournament',
  description: 'Current tournament details with schedule and results',
  input: z.object({
    tour: z.enum(['atp', 'wta']).optional().default('atp'),
  }),
  price: { amount: 3000 },
  handler: async (ctx) => {
    const url = ctx.input.tour === 'wta' ? ESPN_WTA_SCOREBOARD : ESPN_ATP_SCOREBOARD;
    const data = await fetchJSON(url);
    const event = data?.events?.[0];

    if (!event) {
      return { output: { message: 'No active tournament', fetchedAt: new Date().toISOString() } };
    }

    const groupings = event.groupings || [];
    const rounds: any[] = [];

    for (const group of groupings) {
      const roundMatches = (group.competitions || []).map((m: any) => ({
        id: m.id,
        status: m.status?.type?.description,
        result: m.notes?.[0]?.text,
        venue: m.venue?.fullName,
        date: m.date,
      }));
      rounds.push({
        round: group.grouping?.displayName,
        matchCount: roundMatches.length,
        matches: roundMatches.slice(0, 10),
      });
    }

    return {
      output: {
        name: event.name,
        shortName: event.shortName,
        startDate: event.date,
        endDate: event.endDate,
        major: event.major,
        tour: ctx.input.tour.toUpperCase(),
        rounds,
        fetchedAt: new Date().toISOString(),
      }
    };
  },
});

// === PAID ENDPOINT 5: Compare Players ($0.005) ===
addEntrypoint({
  key: 'compare',
  description: 'Compare two players side by side - rankings, points, trends',
  input: z.object({
    player1: z.string(),
    player2: z.string(),
  }),
  price: { amount: 5000 },
  handler: async (ctx) => {
    // Fetch both tours for comprehensive search
    const [atpData, wtaData] = await Promise.all([
      fetchJSON(ESPN_ATP_RANKINGS),
      fetchJSON(ESPN_WTA_RANKINGS),
    ]);

    const allRankings = [
      ...extractRankings(atpData, 200).map((r: any) => ({ ...r, tour: 'ATP' })),
      ...extractRankings(wtaData, 200).map((r: any) => ({ ...r, tour: 'WTA' })),
    ];

    const findPlayer = (name: string) => {
      const searchName = name.toLowerCase();
      return allRankings.find((r: any) =>
        r.player.name?.toLowerCase().includes(searchName) ||
        r.player.shortName?.toLowerCase().includes(searchName)
      );
    };

    const p1 = findPlayer(ctx.input.player1);
    const p2 = findPlayer(ctx.input.player2);

    const comparison: any = {
      player1: p1 ? { query: ctx.input.player1, found: true, ...p1 } : { query: ctx.input.player1, found: false },
      player2: p2 ? { query: ctx.input.player2, found: true, ...p2 } : { query: ctx.input.player2, found: false },
      fetchedAt: new Date().toISOString(),
    };

    if (p1 && p2) {
      comparison.analysis = {
        rankDifference: Math.abs(p1.rank - p2.rank),
        higherRanked: p1.rank < p2.rank ? p1.player.name : p2.player.name,
        pointsDifference: Math.abs(p1.points - p2.points),
        morePoints: p1.points > p2.points ? p1.player.name : p2.player.name,
        sameTour: p1.tour === p2.tour,
      };
    }

    return { output: comparison };
  },
});

const port = Number(process.env.PORT ?? 3000);
console.log(`🎾 Tennis Data Agent running on port ${port}`);

export default { port, fetch: app.fetch };
