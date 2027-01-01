import assert from "node:assert/strict";

// Counts the documents/JSON bytes the real handlers read, including nested reads.
// These are fixture document costs, not Convex billing/index/OCC measurements.
export function database(seed) {
  const tables = structuredClone(seed);
  const reads = {}, bytes = {}, writesByTable = {};
  const pages = new Map(); // cursor -> rows already returned
  let writes = 0;
  const record = (table, rows) => {
    reads[table] = (reads[table] ?? 0) + rows.length;
    bytes[table] = (bytes[table] ?? 0) + Buffer.byteLength(JSON.stringify(rows));
    return structuredClone(rows);
  };
  const db = {
    query(table) {
      const conditions = [];
      let columns = ["_creationTime"], descending = false;
      const result = () => (tables[table] ?? []).filter(row => conditions.every(fn => fn(row)))
        .sort((a, b) => {
          for (const key of columns) {
            const x = a[key] ?? 0, y = b[key] ?? 0;
            if (x !== y) return (x < y ? -1 : 1) * (descending ? -1 : 1);
          }
          return 0;
        });
      const query = {
        withIndex(name, callback) {
          columns = name === "by_user_media_status_lastWatched" ? ["lastWatchedAt", "_creationTime"]
            : name.endsWith("_homeSortAt") ? ["homeSortAt", "_creationTime"]
            : name === "by_user_media_status_autoPausedAt" ? ["autoPausedAt", "_creationTime"]
            : name === "by_user_media_homeRewatch_activityAt" ? ["homeRewatchActivityAt", "_creationTime"]
            : name.includes("season_episode") ? ["season", "episode", "_creationTime"]
            : name.includes("date") ? ["date", "_creationTime"] : ["_creationTime"];
          const q = {};
          for (const [op, compare] of Object.entries({ eq: (a,b) => a === b, gte: (a,b) => a >= b, lte: (a,b) => a <= b, lt: (a,b) => a < b })) {
            q[op] = (key, value) => { conditions.push(row => compare(row[key], value)); return q; };
          }
          callback(q); return query;
        },
        order(order) { descending = order === "desc"; return query; },
        async *[Symbol.asyncIterator]() {
          for (const row of result()) yield record(table, [row])[0];
        },
        async collect() { return record(table, result()); },
        async take(limit) { return record(table, result().slice(0, limit)); },
        async first() { return record(table, result().slice(0, 1))[0] ?? null; },
        async unique() { const rows = result(); assert.ok(rows.length <= 1); return record(table, rows)[0] ?? null; },
        async paginate({ cursor, numItems }) {
          // A real cursor is a position, so deleting an earlier page never skips rows.
          const seen = pages.get(cursor) ?? new Set(), rows = result().filter(row => !seen.has(row));
          const page = rows.slice(0, numItems), next = `${seen.size + page.length}#${pages.size}`;
          pages.set(next, new Set([...seen, ...page]));
          return { page: record(table, page), isDone: page.length === rows.length, continueCursor: next };
        },
      };
      return query;
    },
    async get(id) {
      for (const [table, rows] of Object.entries(tables)) {
        const found = rows.find(row => row._id === id);
        if (found) return record(table, [found])[0];
      }
      return null;
    },
    async patch(id, patch) {
      const table = Object.keys(tables).find(table => tables[table].some(row => row._id === id));
      const row = tables[table]?.find(row => row._id === id);
      assert.ok(row, `Missing ${id}`); Object.assign(row, patch); writes++;
      writesByTable[table] = (writesByTable[table] ?? 0) + 1;
    },
    async delete(id) {
      for (const [table, rows] of Object.entries(tables)) {
        const index = rows.findIndex(row => row._id === id);
        if (index >= 0) { rows.splice(index, 1); writes++; writesByTable[table] = (writesByTable[table] ?? 0) + 1; return; }
      }
      assert.fail(`Missing ${id}`);
    },
    async insert(table, payload) {
      const row = { ...payload, _id: `${table}-${writes}`, _creationTime: Date.now() };
      (tables[table] ??= []).push(row); writes++;
      writesByTable[table] = (writesByTable[table] ?? 0) + 1;
      return row._id;
    },
  };
  return { db, tables, reads, bytes, writesByTable, get writes() { return writes; } };
}
