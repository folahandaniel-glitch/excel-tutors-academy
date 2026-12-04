// Local-only HTTP checks for Messages on the CBT Academy (signed-in sessions for each role).
import pg from "pg";
import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
const env = Object.fromEntries(fs.readFileSync(".env.local", "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
if (!/127\.0\.0\.1|localhost/.test(env.DATABASE_URL)) throw new Error("local database only");
const db = new pg.Client({ connectionString: env.DATABASE_URL }); await db.connect();
const BASE = "http://localhost:3300";
const key = createHash("sha256").update(env.AUTH_SECRET).digest();
let fail = 0; const check = (n, ok, i = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${i ? " (" + i + ")" : ""}`); if (!ok) fail++; };
const { rows: [school] } = await db.query("SELECT id FROM schools WHERE is_default");
const { rows: [cls] } = await db.query("SELECT id FROM classes WHERE code = 'SS2'");
const mk = async (tag, type) => {
  const { rows: [u] } = await db.query(`INSERT INTO users (school_id, email, password_hash, user_type, first_name, last_name, totp_enabled) VALUES ($1,$2,'x',$3,$4,'Test',true)
    ON CONFLICT (lower(email)) DO UPDATE SET user_type = EXCLUDED.user_type RETURNING id`, [school.id, `${tag}@http.test`, type, tag]);
  if (type === "STUDENT") await db.query("INSERT INTO students (user_id, school_id, student_number, class_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [u.id, school.id, `HTTP/${tag}`, cls.id]);
  const tok = randomBytes(32).toString("base64url");
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '1 hour')", [createHmac("sha256", key).update(tok).digest("hex"), u.id]);
  return { id: u.id, tok };
};
const U = { dev: await mk("Dev", "SUPER_ADMIN"), admin: await mk("Admin", "ADMIN"), ada: await mk("Ada", "STUDENT"), mum: await mk("Mum", "PARENT") };
// The student gets access the real way: the Developer generates a code and the student activates it.
const C0 = (t) => ({ cookie: `__Host-fodan_session=${t}` });
const gen = await fetch(BASE + "/api/v1/admin/codes", { method: "POST", headers: { ...C0(U.dev.tok), "content-type": "application/json", origin: BASE }, body: JSON.stringify({ count: 1 }) }).then((r) => r.json());
const act = await fetch(BASE + "/api/v1/me/access/activate", { method: "POST", headers: { ...C0(U.ada.tok), "content-type": "application/json", origin: BASE }, body: JSON.stringify({ code: gen.data?.codes?.[0] }) }).then((r) => r.json());
check("student activates an access code", act.ok === true, JSON.stringify(act.error ?? ""));
const C = (t) => ({ cookie: `__Host-fodan_session=${t}; fodan_session=${t}` });
const get = async (p, t) => { const r = await fetch(BASE + p, { headers: C(t), redirect: "manual" }); let b; try { b = await r.clone().json(); } catch { b = null; } return { s: r.status, b, loc: r.headers.get("location") ?? "", h: r.headers }; };
const post = async (p, t, body, origin = BASE) => { const r = await fetch(BASE + p, { method: "POST", headers: { ...C(t), "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) }); return { s: r.status, b: await r.json().catch(() => null) }; };

const ai = await get("/api/v1/messages/inbox", U.admin.tok);
check("administrator inbox", ai.s === 200, `${ai.s} ${JSON.stringify(ai.b?.error ?? "")}`);
const names = ai.b?.data?.conversations?.map((c) => c.name) ?? [];
check("administrator sees Administrators, PTA and class groups", names.includes("Administrators") && names.includes("PTA") && names.some((n) => n.startsWith("Class:")), names.slice(0, 6).join(", "));
const pta = ai.b.data.conversations.find((c) => c.name === "PTA").id;
const admins = ai.b.data.conversations.find((c) => c.name === "Administrators").id;
const send = await post(`/api/v1/messages/c/${pta}`, U.admin.tok, { op: "send", text: "Welcome to the PTA." });
check("administrator posts in PTA", send.s === 200, JSON.stringify(send.b));
check("cross-site post refused", (await post(`/api/v1/messages/c/${pta}`, U.admin.tok, { op: "send", text: "x" }, "https://evil.test")).s === 403);
const st = await get("/api/v1/messages/inbox", U.ada.tok);
check("student inbox works (COMMUNITY feature on the access period)", st.s === 200, `${st.s} ${JSON.stringify(st.b?.error ?? "")}`);
if (st.s === 200) check("student sees only their class group", st.b.data.conversations.length === 1 && st.b.data.conversations[0].name.startsWith("Class:"), st.b.data.conversations.map((c) => c.name).join(","));
check("student cannot read PTA", (await get(`/api/v1/messages/c/${pta}`, U.ada.tok)).s === 404);
check("student cannot read Administrators", (await get(`/api/v1/messages/c/${admins}`, U.ada.tok)).s === 404);
const pm = await get("/api/v1/messages/inbox", U.mum.tok);
check("parent inbox (parent access)", pm.s === 200 || pm.s === 403, `${pm.s} ${JSON.stringify(pm.b?.error?.message ?? "")}`);
for (const [who, path] of [["admin", "/admin/messages"], ["dev", "/admin/messages/control"], ["dev", "/admin/messages/control?tab=settings"], ["ada", "/student/messages"]]) {
  const r = await get(path, U[who].tok);
  check(`${path} renders for ${who}`, r.s === 200, `${r.s} ${r.loc}`);
  if (path.endsWith("/messages") && r.s === 200) check(`${path}: microphone allowed for voice notes`, /microphone=\(self\)/.test(r.h.get("permissions-policy") ?? ""), r.h.get("permissions-policy"));
}
// The admin area streams, so a refused page arrives as a redirect inside the stream, without the page's content.
const ctlRes = await fetch(BASE + "/admin/messages/control", { headers: C(U.admin.tok), redirect: "manual" });
const ctlBody = await ctlRes.text();
check("control centre refused to an administrator without the permission", !ctlBody.includes("Refused by the rules") && (/denied=1|NEXT_REDIRECT/.test(ctlBody) || ctlRes.status >= 300));
const other = await get("/student/forum", U.ada.tok);
check("existing student forum still works", other.s === 200 || other.s === 307, String(other.s));
await db.end();
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
