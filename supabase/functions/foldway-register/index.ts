// This public registration route accepts only a username and a password.
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "apikey, content-type, authorization",
  "Cache-Control": "no-store",
};
const reply = (status: number, message: string) =>
  Response.json({ message }, { status, headers });
const base = Deno.env.get("SUPABASE_URL")!;
const publishableKeys = Object.values(JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}"));
const permittedKeys = new Set([...publishableKeys, Deno.env.get("SUPABASE_ANON_KEY"), Deno.env.get("FOLDWAY_PUBLISHABLE_KEY")].filter(Boolean));
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default;
const adminHeaders: Record<string, string> = { apikey: service, "Content-Type": "application/json" };
if (service?.startsWith("eyJ")) adminHeaders.Authorization = "Bearer " + service;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, "Use the registration form.");
  if (!permittedKeys.has(request.headers.get("apikey") || "")) return reply(401, "App key is missing.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply(415, "Use the registration form.");
  if (Number(request.headers.get("content-length") || 0) > 2048) return reply(413, "Form is too large.");
  try {
    const raw = await request.text();
    if (raw.length > 2048) return reply(413, "Form is too large.");
    let input;
    try { input = JSON.parse(raw); } catch { return reply(400, "Please check the form."); }
    const name = typeof input?.username === "string" ? input.username.trim().toLowerCase() : "";
    if (!/^[a-z0-9_]{3,32}$/.test(name)) return reply(400, "Use 3–32 letters, numbers or underscores for your username.");
    if (typeof input.password !== "string" || input.password.length < 12 || new TextEncoder().encode(input.password).length > 72) {
      return reply(400, "Use at least 12 characters and at most 72 bytes for your password.");
    }
    const allowance = await fetch(base + "/rest/v1/rpc/foldway_allow_signup", {method: "POST", headers: adminHeaders, body: "{}"});
    if (!allowance.ok) return reply(503, "Registration is temporarily unavailable.");
    if (!(await allowance.json())) return reply(429, "Registration is busy. Please try again next hour.");
    const result = await fetch(base + "/auth/v1/admin/users", {
      method: "POST", headers: adminHeaders,
      body: JSON.stringify({ email: name + "@accounts.foldway.invalid", password: input.password, email_confirm: true }),
    });
    if (result.ok) return reply(201, "Account created.");
    const error = await result.json().catch(() => ({}));
    if (["email_exists", "user_already_exists"].includes(error.code) || /already.*registered|already.*exist/i.test(error.msg || "")) {
      return reply(409, "That username is taken. Choose another or sign in.");
    }
    if (result.status === 422 || result.status === 400) return reply(400, "Please choose a different username or a stronger password.");
    return reply(503, "Registration is temporarily unavailable.");
  } catch { return reply(503, "Could not reach the account service. Please try again."); }
});
