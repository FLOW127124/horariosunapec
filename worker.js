// Intermediario para el buscador público de secciones de UNAPEC (Banner SSB).
// Solo lectura: no usa cuentas ni contraseñas, y no reenvía correos ni IDs de profesores.
const BANNER = "https://registro.unapec.edu.do/StudentRegistrationSsb/ssb";
const ALLOWED = ["https://horariosunapec.nolagnetwork.net", "http://127.0.0.1:8765", "http://localhost:8765"];
const DAYS = [["monday", "Lunes"], ["tuesday", "Martes"], ["wednesday", "Miércoles"], ["thursday", "Jueves"], ["friday", "Viernes"], ["saturday", "Sábado"], ["sunday", "Domingo"]];
const TTL = 60_000; // 1 minuto: cupos casi en vivo sin cargar de más a UNAPEC
// shortcut: caché en memoria por instancia (la Cache API no funciona en workers.dev); pasar a dominio propio + caches.default si el tráfico crece
const memo = new Map();

const hhmm = t => (t && /^\d{4}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2)}` : "");
const name = s => String(s || "").replace(/\s*,\s*/, " ").trim();

async function banner(path, init = {}, jar = []) {
  const r = await fetch(BANNER + path, { ...init, headers: { ...init.headers, Cookie: jar.join("; "), Accept: "application/json" } });
  for (const c of r.headers.getSetCookie?.() || []) jar.push(c.split(";")[0]);
  if (!r.ok) throw new Error(`UNAPEC respondió ${r.status}`);
  return r;
}

async function terms() {
  const r = await banner("/classSearch/getTerms?searchTerm=&offset=1&max=30");
  return (await r.json()).map(t => ({ code: t.code, description: t.description }));
}

async function sections(term, code) {
  const [, subject, number] = code.match(/^([A-Z]+)(\d+[A-Z]?)$/);
  const jar = [];
  // Banner guarda el cuatrimestre en la sesión: primero se elige y luego se busca
  await banner("/term/search?mode=search", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `term=${term}` }, jar);
  const q = new URLSearchParams({ txt_subject: subject, txt_courseNumber: number, txt_term: term, pageOffset: "0", pageMaxSize: "500", sortColumn: "sequenceNumber", sortDirection: "asc" });
  const d = await (await banner(`/searchResults/searchResults?${q}`, {}, jar)).json();
  if (!d.success) throw new Error("UNAPEC no devolvió resultados");
  return (d.data || []).map(s => ({
    nrc: s.courseReferenceNumber,
    section: s.sequenceNumber,
    title: s.courseTitle,
    credits: s.creditHourLow ?? null,
    professor: name(s.faculty?.find(f => f.primaryIndicator)?.displayName || s.faculty?.[0]?.displayName),
    seats: s.seatsAvailable, max: s.maximumEnrollment, enrolled: s.enrollment,
    campus: s.campusDescription, modality: s.scheduleTypeDescription, method: s.instructionalMethodDescription,
    meetings: (s.meetingsFaculty || []).map(m => m.meetingTime).map(t => ({
      days: DAYS.filter(([k]) => t[k]).map(([, v]) => v),
      start: hhmm(t.beginTime), end: hhmm(t.endTime),
      place: [t.buildingDescription, t.room].filter(Boolean).join(" · "),
    })),
  }));
}

async function route(url) {
  if (url.pathname === "/terms") return terms();
  if (url.pathname === "/sections") {
    const term = url.searchParams.get("term") || "", code = (url.searchParams.get("code") || "").toUpperCase().replace(/\s+/g, "");
    if (!/^\d{6}$/.test(term) || !/^[A-Z]{2,5}\d{2,4}[A-Z]?$/.test(code)) throw Object.assign(new Error("Parámetros inválidos"), { status: 400 });
    return { term, code, sections: await sections(term, code) };
  }
  throw Object.assign(new Error("No encontrado"), { status: 404 });
}

export default {
  async fetch(req) {
    const origin = req.headers.get("Origin") || "";
    const headers = { "Access-Control-Allow-Origin": ALLOWED.includes(origin) ? origin : ALLOWED[0], Vary: "Origin", "Content-Type": "application/json; charset=utf-8" };
    if (req.method === "OPTIONS") return new Response(null, { headers: { ...headers, "Access-Control-Allow-Methods": "GET" } });
    if (req.method !== "GET") return new Response(JSON.stringify({ error: "Método no permitido" }), { status: 405, headers });
    const url = new URL(req.url), key = url.pathname + url.search, hit = memo.get(key);
    if (hit && Date.now() - hit.at < TTL) return new Response(hit.body, { headers: { ...headers, "X-Cache": "HIT" } });
    try {
      const body = JSON.stringify(await route(url));
      if (memo.size > 500) memo.clear();
      memo.set(key, { at: Date.now(), body });
      return new Response(body, { headers });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), { status: e.status || 502, headers });
    }
  },
};
