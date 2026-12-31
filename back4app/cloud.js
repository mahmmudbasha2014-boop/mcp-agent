/**
 * Madar Media bridge — Back4App Cloud Code (Express routes on Web Hosting).
 *
 * Same API and the same approval design as server/bridge_api.py:
 *   GET  /health
 *   GET  /tools
 *   POST /tools/call
 *   POST /chat
 *   POST /chat/approve
 *   POST /chat/deny
 *
 * The server issues an approval id + one-time token and keeps the tool call in
 * the database; the call only runs when the client returns that exact token.
 *
 * Configuration: set BRIDGE_TOKEN (required) and optionally GEMINI_API_KEY,
 * GEMINI_MODEL as Config variables in the Back4App dashboard.
 */

const crypto = require("crypto");

const VERSION = "1.0.0";
const APPROVAL_TTL_SECONDS = 300;
const MAX_READ_BYTES = 200000;

const TOOLS = [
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

const TOOLS_BY_NAME = {};
TOOLS.forEach((t) => (TOOLS_BY_NAME[t.name] = t));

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

// ---------- config ----------

const configCache = {};

async function configValue(name) {
  if (process.env[name]) return process.env[name];
  if (Object.prototype.hasOwnProperty.call(configCache, name)) return configCache[name];

  // 1) Setting rows in the database: survives Cloud Code restarts, no extra UI.
  try {
    const query = new Parse.Query("Setting");
    query.equalTo("key", name);
    const row = await query.first({ useMasterKey: true });
    if (row) {
      configCache[name] = row.get("value");
      return configCache[name];
    }
  } catch (e) {
    // fall through
  }

  // 2) Parse Config parameters.
  try {
    const config = await Parse.Config.get();
    const value = config.get(name);
    if (value !== undefined) {
      configCache[name] = value;
      return value;
    }
  } catch (e) {
    // fall through
  }

  return undefined;
}

// ---------- helpers ----------

function cleanFilename(raw) {
  const name = String(raw || "").trim();
  if (!name || name === "." || name === "..") throw new Error("اسم الملف مطلوب");
  if (name.startsWith("/") || name.indexOf("..") !== -1) throw new Error("مسار غير مسموح خارج مساحة العمل");
  return name;
}

function cleanTask(value) {
  let text = String(value || "").trim();
  let changed = true;
  while (changed) {
    changed = false;
    text = text.replace(/^[\s:،\-؛.]+/, "").replace(/[\s:،\-؛.]+$/, "");
    for (const filler of FILLERS) {
      if (text.indexOf(filler + " ") === 0) {
        text = text.slice(filler.length).trim();
        changed = true;
      }
    }
  }
  return text;
}

async function getNote(filename) {
  const query = new Parse.Query("Note");
  query.equalTo("filename", filename);
  return query.first({ useMasterKey: true });
}

async function readNote(filename) {
  const note = await getNote(filename);
  if (!note) return "الملف غير موجود: " + filename;
  const content = note.get("content") || "";
  return content.length > MAX_READ_BYTES ? content.slice(0, MAX_READ_BYTES) + "\n\n[تم قطع العرض]" : content;
}

async function listNotes() {
  const query = new Parse.Query("Note");
  query.ascending("filename");
  query.limit(200);
  const notes = await query.find({ useMasterKey: true });
  if (!notes.length) return "مساحة العمل فاضية.";
  return notes.map((n) => "- " + n.get("filename")).join("\n");
}

async function appendTask(filename, task) {
  const text = String(task || "").trim();
  if (!text) throw new Error("نص المهمة مطلوب");
  const note = await getNote(filename);
  const line = "- [ ] " + text + "\n";
  if (note) {
    note.set("content", (note.get("content") || "") + line);
    await note.save(null, { useMasterKey: true });
  } else {
    const created = new Parse.Object("Note");
    created.set("filename", filename);
    created.set("content", line);
    await created.save(null, { useMasterKey: true });
  }
  return "تمت إضافة المهمة إلى " + filename;
}

async function runTool(name, args) {
  if (name === "read_note") return readNote(cleanFilename(args.filename));
  if (name === "list_notes") return listNotes();
  if (name === "append_task") return appendTask(cleanFilename(args.filename), args.task);
  throw new Error("أداة غير معروفة: " + name);
}

async function audit(event, fields) {
  try {
    const entry = new Parse.Object("AuditLog");
    entry.set("event", event);
    entry.set("fields", fields || {});
    await entry.save(null, { useMasterKey: true });
  } catch (e) {
    // auditing must never break the request
  }
}

function requireToken(req, res, next) {
  (async () => {
    const expected = await configValue("BRIDGE_TOKEN");
    if (!expected) return res.status(503).json({ detail: "BRIDGE_TOKEN is not configured on the server" });
    const header = req.headers.authorization || "";
    if (header.indexOf("Bearer ") !== 0) return res.status(401).json({ detail: "Missing Bearer token" });
    const provided = header.slice(7).trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(String(expected));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ detail: "Invalid token" });
    }
    next();
  })().catch((err) => res.status(500).json({ detail: String(err.message || err) }));
}

// ---------- approvals ----------

async function createApproval(tool, args, userMessage) {
  const id = "apr_" + crypto.randomBytes(8).toString("hex");
  const token = crypto.randomBytes(32).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const obj = new Parse.Object("Approval");
  obj.set("approvalId", id);
  obj.set("token", token);
  obj.set("toolName", tool.name);
  obj.set("arguments", args || {});
  obj.set("userMessage", userMessage || "");
  obj.set("used", false);
  obj.set("expiresAt", new Date(Date.now() + APPROVAL_TTL_SECONDS * 1000));
  await obj.save(null, { useMasterKey: true });
  await audit("approval_issued", { tool: tool.name, approval_id: id });
  return {
    status: "approval_required",
    approval: {
      id: id,
      token: token,
      tool_name: tool.name,
      arguments: args || {},
      reason: tool.description,
      expires_at: Math.floor(Date.now() / 1000) + APPROVAL_TTL_SECONDS,
    },
    expires_in: APPROVAL_TTL_SECONDS,
    notice: "التنفيذ محتاج موافقتك. التوكن ده بيتصرف مرة واحدة.",
  };
}

async function consumeApproval(id, token) {
  const query = new Parse.Query("Approval");
  query.equalTo("approvalId", String(id || ""));
  const obj = await query.first({ useMasterKey: true });
  if (!obj) throw new Error("طلب الموافقة غير موجود أو انتهت صلاحيته");
  if (obj.get("used")) throw new Error("طلب الموافقة مستخدم بالفعل");
  if (new Date(obj.get("expiresAt")).getTime() < Date.now()) throw new Error("انتهت صلاحية طلب الموافقة");
  const a = Buffer.from(String(token || ""));
  const b = Buffer.from(String(obj.get("token") || ""));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error("توكن الموافقة غير صحيح");
  obj.set("used", true);
  await obj.save(null, { useMasterKey: true });
  return obj;
}

// ---------- router ----------

function fallbackDecide(message) {
  const text = String(message || "").trim();
  const match = text.match(FILE_RE);
  const filename = match ? match[1] : undefined;

  if (WRITE_VERBS.some((v) => text.indexOf(v) !== -1)) {
    let task = text;
    const verb = WRITE_VERBS.find((v) => task.indexOf(v) !== -1);
    if (verb) task = task.split(verb)[1] || "";
    if (filename) task = task.replace(filename, "");
    return {
      action: "tool",
      tool_name: "append_task",
      arguments: { filename: filename || "tasks.md", task: cleanTask(task) || text },
    };
  }
  if (LIST_WORDS.some((w) => text.toLowerCase().indexOf(w) !== -1)) {
    return { action: "tool", tool_name: "list_notes", arguments: {} };
  }
  if (READ_VERBS.some((v) => text.indexOf(v) !== -1)) {
    return { action: "tool", tool_name: "read_note", arguments: { filename: filename || "notes.md" } };
  }
  if (filename && (text.indexOf("ملف") !== -1 || text.indexOf("note") !== -1)) {
    return { action: "tool", tool_name: "read_note", arguments: { filename: filename } };
  }
  return { action: "reply", reply: HELP_REPLY };
}

async function geminiDecide(message, apiKey, model) {
  const body = {
    system_instruction: {
      parts: [
        {
          text:
            "أنت وكيل ينفّذ أوامر المستخدم عبر أدوات محددة فقط. لو الأمر يحتاج أداة نادِ الأداة المناسبة. وبعد النتيجة اكتب جملة قصيرة بالعربية.",
        },
      ],
    },
    contents: [{ role: "user", parts: [{ text: message }] }],
    tools: [
      {
        function_declarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
      },
    ],
  };
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + (model || "gemini-2.5-flash") + ":generateContent",
    { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body) }
  );
  if (!response.ok) throw new Error("Gemini " + response.status + ": " + (await response.text()).slice(0, 200));
  const data = await response.json();
  const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const callPart = parts.find((p) => p.functionCall);
  if (callPart && TOOLS_BY_NAME[callPart.functionCall.name]) {
    return {
      action: "tool",
      tool_name: callPart.functionCall.name,
      arguments: callPart.functionCall.args || {},
      engine: "gemini",
    };
  }
  const text = parts.filter((p) => typeof p.text === "string").map((p) => p.text).join("").trim();
  return { action: "reply", reply: text || HELP_REPLY, engine: "gemini" };
}

async function decide(message) {
  const apiKey = await configValue("GEMINI_API_KEY");
  if (apiKey) {
    try {
      return await geminiDecide(message, apiKey, await configValue("GEMINI_MODEL"));
    } catch (error) {
      const decision = fallbackDecide(message);
      decision.engine = "fallback";
      decision.gemini_error = String(error.message || error).slice(0, 200);
      return decision;
    }
  }
  const decision = fallbackDecide(message);
  decision.engine = "fallback";
  return decision;
}

// ---------- cloud functions ----------
// Called as POST https://parseapi.back4app.com/functions/<name>
// Body: JSON. Response: { "result": ... }

function authError(req) {
  return (async () => {
    const expected = await configValue("BRIDGE_TOKEN");
    if (!expected) return { status: 503, body: { detail: "BRIDGE_TOKEN is not configured on the server" } };
    const header = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
    if (header.indexOf("Bearer ") !== 0) return { status: 401, body: { detail: "Missing Bearer token" } };
    const provided = header.slice(7).trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(String(expected));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { status: 403, body: { detail: "Invalid token" } };
    }
    return null;
  })();
}

function fail(status, error) {
  const err = new Parse.Error(Parse.Error.VALIDATION_ERROR, String((error && error.message) || error));
  err.status = status;
  throw err;
}

Parse.Cloud.define("health", async function () {
  const apiKey = await configValue("GEMINI_API_KEY");
  const token = await configValue("BRIDGE_TOKEN");
  return {
    status: "ok",
    version: VERSION,
    gemini: apiKey ? "configured" : "missing",
    engine: apiKey ? "gemini" : "fallback",
    tools: TOOLS.map(function (t) { return t.name; }),
    auth_configured: Boolean(token),
  };
});

Parse.Cloud.define("tools", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const apiKey = await configValue("GEMINI_API_KEY");
  return { tools: TOOLS, engine: apiKey ? "gemini" : "fallback" };
});

Parse.Cloud.define("callTool", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const tool = TOOLS_BY_NAME[params.tool_name];
  if (!tool) fail(404, "أداة غير معروفة: " + params.tool_name);
  if (tool.requires_approval) return await createApproval(tool, params.arguments, "/tools/call: " + tool.name);
  const result = await runTool(tool.name, params.arguments || {});
  await audit("tool_executed", { tool: tool.name, kind: tool.kind });
  return { status: "executed", tool_name: tool.name, result: result, reply: result };
});

Parse.Cloud.define("chat", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const message = String((req.params || {}).message || "").trim();
  if (!message) fail(400, "message مطلوب");

  const decision = await decide(message);
  if (decision.action === "reply") {
    await audit("chat_reply", { engine: decision.engine });
    const payload = { status: "reply", reply: decision.reply, engine: decision.engine };
    if (decision.gemini_error) payload.gemini_error = decision.gemini_error;
    return payload;
  }

  const tool = TOOLS_BY_NAME[decision.tool_name];
  if (!tool) return { status: "reply", reply: HELP_REPLY, engine: decision.engine };

  if (tool.requires_approval) {
    const payload = await createApproval(tool, decision.arguments, message);
    payload.engine = decision.engine;
    return payload;
  }

  const result = await runTool(tool.name, decision.arguments || {});
  await audit("tool_executed", { tool: tool.name, kind: tool.kind });
  return {
    status: "executed",
    tool_name: tool.name,
    arguments: decision.arguments || {},
    result: result,
    reply: result,
    engine: decision.engine,
  };
});

Parse.Cloud.define("approve", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const approval = await consumeApproval(params.approval_id, params.approval_token);
  const toolName = approval.get("toolName");
  const args = approval.get("arguments") || {};
  const result = await runTool(toolName, args);
  await audit("tool_executed", { tool: toolName, approved: true, approval_id: approval.get("approvalId") });
  return { status: "executed", tool_name: toolName, arguments: args, result: result, reply: result };
});

Parse.Cloud.define("deny", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const approval = await consumeApproval(params.approval_id, params.approval_token);
  await audit("approval_denied", { tool: approval.get("toolName"), approval_id: approval.get("approvalId") });
  return { status: "denied", reply: "تم رفض التنفيذ، ومفيش أي تغيير حصل في الملفات." };
});
