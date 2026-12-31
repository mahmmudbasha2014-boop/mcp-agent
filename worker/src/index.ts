/**
 * Madar Media bridge — Cloudflare Worker port of server/bridge_api.py.
 *
 * Same routes, same approval design: the server issues an approval id + one
 * time token, keeps the tool call itself, and only runs it when the client
 * returns that exact token. Approvals live in KV with a TTL, so a token really
 * is single-use and expires on its own.
 */

export interface Env {
  BRIDGE_TOKEN: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  APPROVALS: KVNamespace;
  NOTES: KVNamespace;
}

const VERSION = "1.0.0";
const APPROVAL_TTL_SECONDS = 300;
const MAX_READ_BYTES = 200_000;

type Kind = "read" | "write";

interface ToolSpec {
  name: string;
  kind: Kind;
  requires_approval: boolean;
  description: string;
  parameters: Record<string, unknown>;
}

const TOOLS: ToolSpec[] = [
  {
    name: "read_note",
    kind: "read",
    requires_approval: false,
    description: "قراءة محتوى ملف ملاحظة من داخل مساحة العمل.",
    parameters: {
      type: "OBJECT",
      properties: { filename: { type: "STRING", description: "اسم الملف مثل notes.md" } },
      required: ["filename"],
    },
  },
  {
    name: "list_notes",
    kind: "read",
    requires_approval: false,
    description: "عرض قائمة الملفات الموجودة داخل مساحة العمل.",
    parameters: { type: "OBJECT", properties: {}, required: [] },
  },
  {
    name: "append_task",
    kind: "write",
    requires_approval: true,
    description: "إضافة مهمة جديدة في نهاية ملف (تعديل يحتاج موافقة).",
    parameters: {
      type: "OBJECT",
      properties: {
        filename: { type: "STRING", description: "اسم الملف مثل tasks.md" },
        task: { type: "STRING", description: "نص المهمة المراد إضافتها" },
      },
      required: ["filename", "task"],
    },
  },
];

const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

const HELP_REPLY =
  "أنا وكيل بيشتغل على أدوات جوه مساحة عمل صغيرة.\n" +
  "• «اقرأ notes.md» لقراءة ملف.\n" +
  "• «اعرض الملفات» لقائمة الملفات.\n" +
  "• «أضف مهمة في tasks.md: مراجعة التقرير» لإضافة مهمة (هيطلب موافقتك الأول).";

const WRITE_VERBS = ["أضف", "اضف", "ضيف", "إضافة", "اضافه", "أضيفي", "سجل", "اكتب مهمة"];
const LIST_WORDS = ["الملفات", "قائمة الملفات", "ايه الموجود", "إيه الموجود", "اعرض الملفات", "وريني الملفات"];
const READ_VERBS = ["اقرأ", "اقرا", "اعرض", "افتح", "وريني", "قولي محتوى", "إيه في", "ايه في", "محتوى"];
const FILLERS = ["مهمة جديدة", "مهمه جديدة", "مهمة", "مهمه", "في", "فى", "جوه", "على", "إلى", "الى", "بعنوان", "باسم"];
const FILE_RE = /([\w\u0600-\u06FF._-]+\.(?:md|txt|json|log|csv))/;

// ---------- helpers ----------

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function authorized(request: Request, env: Env): Response | null {
  if (!env.BRIDGE_TOKEN) return json({ detail: "BRIDGE_TOKEN is not configured on the server" }, 503);
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return json({ detail: "Missing Bearer token" }, 401);
  if (!constantTimeEqual(header.slice(7).trim(), env.BRIDGE_TOKEN)) {
    return json({ detail: "Invalid token" }, 403);
  }
  return null;
}

function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return btoa(String.fromCharCode(...buf)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function cleanFilename(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (!name || name === "." || name === "..") throw new Error("اسم الملف مطلوب");
  if (name.startsWith("/") || name.includes("..")) throw new Error("مسار غير مسموح خارج مساحة العمل");
  return name;
}

async function readNote(env: Env, filename: string): Promise<string> {
  const key = `file:${filename}`;
  const value = await env.NOTES.get(key);
  if (value === null) return `الملف غير موجود: ${filename}`;
  return value.length > MAX_READ_BYTES ? value.slice(0, MAX_READ_BYTES) + "\n\n[تم قطع العرض]" : value;
}

async function listNotes(env: Env): Promise<string> {
  const list = await env.NOTES.list({ prefix: "file:" });
  if (!list.keys.length) return "مساحة العمل فاضية.";
  return list.keys.map((k) => `- ${k.name.slice(5)}`).join("\n");
}

async function appendTask(env: Env, filename: string, task: string): Promise<string> {
  if (!task.trim()) throw new Error("نص المهمة مطلوب");
  const key = `file:${filename}`;
  const current = (await env.NOTES.get(key)) ?? "";
  await env.NOTES.put(key, `${current}- [ ] ${task.trim()}\n`);
  return `تمت إضافة المهمة إلى ${filename}`;
}

async function runTool(env: Env, name: string, args: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "read_note":
      return readNote(env, cleanFilename(args.filename));
    case "list_notes":
      return listNotes(env);
    case "append_task":
      return appendTask(env, cleanFilename(args.filename), String(args.task ?? ""));
    default:
      throw new Error(`أداة غير معروفة: ${name}`);
  }
}

async function audit(env: Env, event: string, fields: Record<string, unknown> = {}): Promise<void> {
  const key = `audit:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await env.APPROVALS.put(key, JSON.stringify({ ts: new Date().toISOString(), event, ...fields }), {
    expirationTtl: 60 * 60 * 24 * 7,
  });
}

// ---------- router ----------

function fallbackDecide(message: string): { action: "reply" | "tool"; reply?: string; tool_name?: string; arguments?: Record<string, unknown> } {
  const text = message.trim();
  const match = text.match(FILE_RE);
  const filename = match ? match[1] : undefined;

  if (WRITE_VERBS.some((v) => text.includes(v))) {
    let task = text;
    const verb = WRITE_VERBS.find((v) => task.includes(v));
    if (verb) task = task.split(verb)[1] ?? "";
    if (filename) task = task.replace(filename, "");
    task = cleanTask(task) || text;
    return { action: "tool", tool_name: "append_task", arguments: { filename: filename ?? "tasks.md", task } };
  }
  if (LIST_WORDS.some((w) => text.toLowerCase().includes(w))) {
    return { action: "tool", tool_name: "list_notes", arguments: {} };
  }
  if (READ_VERBS.some((v) => text.includes(v))) {
    return { action: "tool", tool_name: "read_note", arguments: { filename: filename ?? "notes.md" } };
  }
  if (filename && (text.includes("ملف") || text.includes("note"))) {
    return { action: "tool", tool_name: "read_note", arguments: { filename } };
  }
  return { action: "reply", reply: HELP_REPLY };
}

function cleanTask(value: string): string {
  let text = value.trim();
  let changed = true;
  while (changed) {
    changed = false;
    text = text.replace(/^[\s:،\-؛.]+/, "").replace(/[\s:،\-؛.]+$/, "");
    for (const filler of FILLERS) {
      if (text.startsWith(filler + " ")) {
        text = text.slice(filler.length).trim();
        changed = true;
      }
    }
  }
  return text;
}

async function geminiDecide(env: Env, message: string) {
  const body = {
    system_instruction: {
      parts: [{ text: "أنت وكيل ينفّذ أوامر المستخدم عبر أدوات محددة فقط. لو الأمر يحتاج أداة نادِ الأداة المناسبة. وبعد النتيجة اكتب جملة قصيرة بالعربية." }],
    },
    contents: [{ role: "user", parts: [{ text: message }] }],
    tools: [{ function_declarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }],
  };
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL || "gemini-2.5-flash"}:generateContent`,
    { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY! }, body: JSON.stringify(body) },
  );
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data: any = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const call = parts.find((p: any) => p.functionCall)?.functionCall;
  if (call && TOOLS_BY_NAME.has(call.name)) {
    return { action: "tool" as const, tool_name: call.name as string, arguments: (call.args ?? {}) as Record<string, unknown>, engine: "gemini" };
  }
  const text = parts.filter((p: any) => typeof p.text === "string").map((p: any) => p.text).join("").trim();
  return { action: "reply" as const, reply: text || HELP_REPLY, engine: "gemini" };
}

async function decide(env: Env, message: string) {
  if (env.GEMINI_API_KEY) {
    try {
      return await geminiDecide(env, message);
    } catch (error) {
      const decision = fallbackDecide(message);
      return { ...decision, engine: "fallback", gemini_error: String(error).slice(0, 200) };
    }
  }
  return { ...fallbackDecide(message), engine: "fallback" };
}

// ---------- approvals ----------

interface ApprovalRecord {
  id: string;
  token: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  reason: string;
  user_message: string;
}

async function createApproval(env: Env, tool: ToolSpec, args: Record<string, unknown>, userMessage: string) {
  const id = `apr_${randomToken(8)}`;
  const token = randomToken(32);
  const record: ApprovalRecord = { id, token, tool_name: tool.name, arguments: args, reason: tool.description, user_message: userMessage };
  await env.APPROVALS.put(`apr:${id}`, JSON.stringify(record), { expirationTtl: APPROVAL_TTL_SECONDS });
  await audit(env, "approval_issued", { tool: tool.name, approval_id: id });
  return {
    status: "approval_required",
    approval: { id, token, tool_name: tool.name, arguments: args, reason: tool.description, expires_at: Date.now() / 1000 + APPROVAL_TTL_SECONDS },
    expires_in: APPROVAL_TTL_SECONDS,
    notice: "التنفيذ محتاج موافقتك. التوكن ده بيتصرف مرة واحدة.",
  };
}

async function consumeApproval(env: Env, id: string, token: string): Promise<ApprovalRecord> {
  const raw = await env.APPROVALS.get(`apr:${id}`);
  if (!raw) throw new Error("طلب الموافقة غير موجود أو انتهت صلاحيته");
  const record = JSON.parse(raw) as ApprovalRecord;
  if (!constantTimeEqual(record.token, token)) throw new Error("توكن الموافقة غير صحيح");
  await env.APPROVALS.delete(`apr:${id}`);
  return record;
}

// ---------- routes ----------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") return new Response(null, { status: 204 });

    if (path === "/" && request.method === "GET") {
      return json({ name: "Madar Media Bridge", version: VERSION, health: "/health" });
    }

    if (path === "/health" && request.method === "GET") {
      return json({
        status: "ok",
        version: VERSION,
        gemini: env.GEMINI_API_KEY ? "configured" : "missing",
        engine: env.GEMINI_API_KEY ? "gemini" : "fallback",
        tools: TOOLS.map((t) => t.name),
        auth_configured: Boolean(env.BRIDGE_TOKEN),
      });
    }

    const denied = authorized(request, env);
    if (denied) return denied;

    try {
      if (path === "/tools" && request.method === "GET") {
        return json({ tools: TOOLS, engine: env.GEMINI_API_KEY ? "gemini" : "fallback" });
      }

      if (path === "/tools/call" && request.method === "POST") {
        const body: any = await request.json();
        const tool = TOOLS_BY_NAME.get(body.tool_name);
        if (!tool) return json({ detail: `أداة غير معروفة: ${body.tool_name}` }, 404);
        if (tool.requires_approval) return json(await createApproval(env, tool, body.arguments ?? {}, `/tools/call: ${tool.name}`));
        const result = await runTool(env, tool.name, body.arguments ?? {});
        await audit(env, "tool_executed", { tool: tool.name, kind: tool.kind });
        return json({ status: "executed", tool_name: tool.name, result, reply: result });
      }

      if (path === "/chat" && request.method === "POST") {
        const body: any = await request.json();
        const message = String(body.message ?? "").trim();
        if (!message) return json({ detail: "message مطلوب" }, 400);

        const decision = await decide(env, message);
        if (decision.action === "reply") {
          await audit(env, "chat_reply", { engine: decision.engine });
          return json({ status: "reply", reply: decision.reply, engine: decision.engine, ...(("gemini_error" in decision) ? { gemini_error: (decision as any).gemini_error } : {}) });
        }

        const tool = TOOLS_BY_NAME.get(decision.tool_name!);
        if (!tool) return json({ status: "reply", reply: HELP_REPLY, engine: decision.engine });
        const args = (decision.arguments ?? {}) as Record<string, unknown>;

        if (tool.requires_approval) {
          return json({ ...(await createApproval(env, tool, args, message)), engine: decision.engine });
        }

        const result = await runTool(env, tool.name, args);
        await audit(env, "tool_executed", { tool: tool.name, kind: tool.kind });
        return json({ status: "executed", tool_name: tool.name, arguments: args, result, reply: result, engine: decision.engine });
      }

      if (path === "/chat/approve" && request.method === "POST") {
        const body: any = await request.json();
        const approval = await consumeApproval(env, body.approval_id, body.approval_token);
        const result = await runTool(env, approval.tool_name, approval.arguments);
        await audit(env, "tool_executed", { tool: approval.tool_name, approved: true, approval_id: approval.id });
        return json({ status: "executed", tool_name: approval.tool_name, arguments: approval.arguments, result, reply: result });
      }

      if (path === "/chat/deny" && request.method === "POST") {
        const body: any = await request.json();
        const approval = await consumeApproval(env, body.approval_id, body.approval_token);
        await audit(env, "approval_denied", { tool: approval.tool_name, approval_id: approval.id });
        return json({ status: "denied", reply: "تم رفض التنفيذ، ومفيش أي تغيير حصل في الملفات." });
      }

      if (path === "/audit" && request.method === "GET") {
        const list = await env.APPROVALS.list({ prefix: "audit:", limit: 50 });
        const entries = await Promise.all(list.keys.slice(-20).map(async (k) => JSON.parse((await env.APPROVALS.get(k.name)) || "{}")));
        return json({ entries });
      }

      return json({ detail: "Not found" }, 404);
    } catch (error) {
      return json({ detail: String((error as Error).message || error) }, 400);
    }
  },
};
