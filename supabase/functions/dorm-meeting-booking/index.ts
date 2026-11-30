// Private server-to-server entry point for the Dorm meeting integration.
// The dedicated token is never placed in client code, the URL, or logs.
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return response({ message: "僅接受預約連動請求。" }, 405);
  const token = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) return response({ message: "預約連動驗證未通過。" }, 401);
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length") || 0) > 24000)
    return response({ message: "會議資料格式錯誤。" }, 400);
  try {
    const body = await request.text();
    if (body.length > 24000) return response({ message: "會議資料過長。" }, 400);
    const payload = JSON.parse(body);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return response({ message: "會議資料格式錯誤。" }, 400);
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((v) => v.toString(16).padStart(2,"0")).join("");
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return response({ message: "共享排程連動暫時無法使用。" }, 503);
    const rpc = await fetch(url + "/rest/v1/rpc/for_e_dorm_meeting_bridge", {
      method: "POST", headers: { "content-type": "application/json", apikey: serviceKey, authorization: "Bearer " + serviceKey },
      body: JSON.stringify({ p_token_hash: hash, p_request: payload }),
    });
    if (!rpc.ok) return response({ message: "共享排程連動暫時無法使用。" }, 503);
    const result = await rpc.json();
    if (result?.ok === true) return response(result);
    const status = [400,401,403,409].includes(result?.status) ? result.status : 503;
    return response({ message: typeof result?.message === "string" ? result.message : "會議室預約未完成。" }, status);
  } catch {
    return response({ message: "共享排程連動暫時無法使用。" }, 503);
  }
});
