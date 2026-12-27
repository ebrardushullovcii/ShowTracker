// Compact copies of the regular season shapes observed on December 26.
// No viewer data or provider requests. Only the undated positions use real IDs.
export const historicalCases = [
  { tmdbId: 13553, imdbId: "tt0360300", title: "Phantom Investigators", sizes: [13],
    missing: [[1, 24579, 7, [501154,501155,501156,501157,501158,501159,501160]]] },
  { tmdbId: 83615, imdbId: "tt5102262", title: "Our Cafe", sizes: [26,22,0,0,0,0,0,0,0],
    missing: [[2, 159504, 18, [2394587,2394588,2394589,2394590,2394591]]] },
  { tmdbId: 3003, imdbId: "tt0299278", title: "The Cramp Twins", sizes: [18,8,19,7], ended: true,
    missing: [[3, 9641, 19, [229086]], [4, 9642, 7, [4685323]]] },
  { tmdbId: 14705, imdbId: "tt0282315", title: "The Tom and Jerry Comedy Show", sizes: [45], ended: true,
    missing: [[1, 26202, 11, [526876,526886]], [1, 26202, 14, [526894,526895,526888,526896,526892,
      526889,526890,526870,526893,526891,526898,526899,526871,526900,526901,526897,526872]]] },
  { tmdbId: 47480, imdbId: "tt3559124", title: "The Tom and Jerry Show", sizes: [52,78,78,78,39], ended: true,
    missing: [[3, 146783, 60, [2792505]]] },
];

export function historicalSeries({ tmdbId, imdbId, title, sizes, missing, ended }) {
  const seasons = sizes.map((size, i) => ({
    season_number: i + 1, id: i + 1, episodes: Array.from({ length: size }, (_, j) => ({
      show_id: tmdbId, id: (i + 1) * 1000 + j, season_number: i + 1, episode_number: j + 1,
      name: "Episode " + (j + 1), air_date: new Date(Date.UTC(2001 + i, 0, j + 1)).toISOString().slice(0, 10),
    })),
  }));
  for (const [sn, seasonId, first, ids] of missing) {
    const season = seasons[sn - 1];
    season.id = seasonId;
    ids.forEach((id, index) => Object.assign(season.episodes[first - 1 + index], { id, air_date: null }));
  }
  const episodes = seasons.flatMap(season => season.episodes);
  const summary = { id: tmdbId, name: title, external_ids: { imdb_id: imdbId },
    number_of_seasons: seasons.length, number_of_episodes: episodes.length, episode_run_time: [30],
    status: ended ? "Ended" : "Returning Series", last_episode_to_air: episodes.filter(e => e.air_date).at(-1),
    seasons: seasons.map(s => ({ id: s.id, season_number: s.season_number, episode_count: s.episodes.length })) };
  const fetch = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tv/" + tmdbId)) return Response.json(summary);
    const season = seasons.find(s => path.endsWith("/tv/" + tmdbId + "/season/" + s.season_number));
    if (season) return Response.json(season);
    throw new Error("Unexpected provider request");
  };
  return { summary, episodes, seasons, fetch };
}
