import fs from "node:fs/promises";
import path from "node:path";

const SITES = ["KPAH", "KCGI", "KEVV", "KMVN", "KOWB"];
const UA = "avnfp-github-pages-snapshot (contact@example.com)";

// MOS/LAMP report visibility (SM) and ceiling (ft) as category numbers
const VIS_CAT = { 1: "<1/2", 2: "1/2-<1", 3: "1-<2", 4: "2-<3", 5: "3-5", 6: "6", 7: ">6" };
const CIG_CAT = {
  1: "<200", 2: "200-400", 3: "500-900", 4: "1000-1900",
  5: "2000-3000", 6: "3100-6500", 7: "6600-12000", 8: ">12000/UNL"
};

// Retry server errors, rate limits and network drops up to 4 times
async function fetchText(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
      if (res.ok) return await res.text();
      const err = new Error(`HTTP ${res.status} for ${url}`);
      err.permanent = res.status < 500 && res.status !== 429;
      throw err;
    } catch (err) {
      if (err.permanent || attempt >= 4) throw err;
      console.warn(`Attempt ${attempt} failed (${err.message}); retrying`);
      await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
}

function formatTafLines(rawTaf) {
  return String(rawTaf || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+(FM\d{6}|TEMPO\b|BECMG\b|PROB\d{2}\b)/g, "\n  $1");
}

function formatMosRows(model, site, rows) {
  if (!Array.isArray(rows) || !rows.length) return `No ${model} MOS records returned for ${site}.`;
  const lines = rows.slice(0, 18).map((r) => {
    const t = r.ftime || r.runtime || "";
    const w = r.wdr != null && r.wsp != null
      ? `${String(r.wdr).padStart(3, "0")}${String(r.wsp).padStart(2, "0")}KT`
      : "";
    const vis = VIS_CAT[r.vis] ? `${VIS_CAT[r.vis]}SM` : "";
    const cig = CIG_CAT[r.cig] ? `CIG ${CIG_CAT[r.cig]}` : "";
    const sky = r.cld || "";
    const wx = r.obv && r.obv !== "N" ? r.obv : "";
    return `${t}  ${w}  ${vis}  ${cig}  ${sky}  ${wx}`.trim();
  });
  return `${model} MOS GUIDANCE (${site})\n` + lines.join("\n");
}

async function main() {
  const ids = encodeURIComponent(SITES.join(","));
  const metarRaw = await fetchText(
    `https://aviationweather.gov/api/data/metar?ids=${ids}&hours=12&format=raw`
  );
  const tafRaw = await fetchText(
    `https://aviationweather.gov/api/data/taf?ids=${ids}&format=raw`
  );

  const sites = {};
  for (const s of SITES) sites[s] = { metars: [], taf: "", lamp: "", mos: "" };

  for (const line of metarRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const m = line.match(/\b(K[A-Z]{3})\b/);
    if (m && sites[m[1]]) sites[m[1]].metars.push(line);
  }

  for (const blk of tafRaw.split(/\r?\n(?=(?:TAF\s+)?K[A-Z]{3}\b)/).map((b) => b.trim()).filter(Boolean)) {
    const m = blk.match(/\b(K[A-Z]{3})\b/);
    if (m && sites[m[1]] && !sites[m[1]].taf) {
      sites[m[1]].taf = formatTafLines(blk);
    }
  }

  for (const s of SITES) {
    for (const model of ["LAMP", "GFS"]) {
      try {
        // IEM's code for LAMP is LAV
        const code = model === "LAMP" ? "LAV" : model;
        const url = `https://mesonet.agron.iastate.edu/api/1/mos.json?station=${s}&model=${code}`;
        const json = JSON.parse(await fetchText(url));
        const formatted = formatMosRows(model, s, json.data);
        if (model === "LAMP") sites[s].lamp = formatted;
        else sites[s].mos = formatted;
      } catch (err) {
        const msg = `${model} fetch error for ${s}: ${err.message}`;
        if (model === "LAMP") sites[s].lamp = msg;
        else sites[s].mos = msg;
      }
    }
  }

  const payload = {
    fetchedUtc: new Date().toISOString().replace("T", " ").slice(0, 19) + "Z",
    sites
  };

  await fs.mkdir(path.join(process.cwd(), "data"), { recursive: true });
  await fs.writeFile(
    path.join(process.cwd(), "data", "weather.json"),
    JSON.stringify(payload, null, 2) + "\n",
    "utf8"
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
