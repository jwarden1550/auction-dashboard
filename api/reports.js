/**
 * Arena Auctions — the monthly reports, kept where everyone can read them.
 *
 * GET    /api/reports              { ok, reports: [ ...newest month first ] }
 * POST   /api/reports   {report}   keep one; replaces that month's report
 * DELETE /api/reports?month=YYYY-MM
 *
 * A report is drafted in the browser from the book it has already loaded, and
 * used to be kept in that browser alone, so nobody else saw it. This keeps
 * each one as a small JSON file in a private Vercel Blob store
 * (auction-dashboard-reports), one file per month: reports/2026-11.json.
 *
 * It is the only endpoint here that writes anything, and what it writes is
 * the dashboard's own reports -- nothing in Arena's systems. The store is
 * private: the files have no public address, and are only reachable through
 * this function, which sits behind the same deployment password as the page.
 *
 * Env: BLOB_READ_WRITE_TOKEN (set by Vercel when the store was linked).
 */

const { put, list, get, del } = require('@vercel/blob');

const PREFIX = 'reports/';
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_BYTES = 400 * 1024;          // a report is about 18 KB; this is a guard, not a budget
const pathOf = month => `${PREFIX}${month}.json`;

async function readOne(pathname) {
  const got = await get(pathname, { access: 'private', useCache: false });
  if (!got || !got.stream) return null;
  const text = await new Response(got.stream).text();
  try { return JSON.parse(text); } catch (_) { return null; }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(200).json({ ok: false, error: 'report storage is not connected' });
  }
  try {
    if (req.method === 'GET') {
      const files = [];
      let cursor, more = true;
      while (more) {
        const page = await list({ prefix: PREFIX, limit: 1000, cursor });
        files.push(...page.blobs);
        cursor = page.cursor; more = page.hasMore;
      }
      const reports = (await Promise.all(files.map(f => readOne(f.pathname))))
        .filter(r => r && MONTH.test(String(r.month || '')))
        .sort((a, b) => b.month.localeCompare(a.month));
      return res.status(200).json({ ok: true, reports });
    }

    if (req.method === 'POST') {
      const rep = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (!rep || rep.v !== 1 || !MONTH.test(String(rep.month || '')) || !Array.isArray(rep.paras) || !Array.isArray(rep.tables)) {
        return res.status(200).json({ ok: false, error: 'that is not a report' });
      }
      const text = JSON.stringify(rep);
      if (Buffer.byteLength(text) > MAX_BYTES) {
        return res.status(200).json({ ok: false, error: 'the report is too large to keep' });
      }
      // the month names the file, so running a month again replaces its report
      await put(pathOf(rep.month), text, {
        access: 'private', allowOverwrite: true, addRandomSuffix: false,
        contentType: 'application/json', cacheControlMaxAge: 60
      });
      return res.status(200).json({ ok: true, month: rep.month });
    }

    if (req.method === 'DELETE') {
      const month = String((req.query || {}).month || '');
      if (!MONTH.test(month)) return res.status(200).json({ ok: false, error: 'which month?' });
      await del(pathOf(month));
      return res.status(200).json({ ok: true, month });
    }

    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ ok: false, error: 'method not allowed' });
  } catch (e) {
    return res.status(200).json({ ok: false, error: String((e && e.message) || e).slice(0, 300) });
  }
};
