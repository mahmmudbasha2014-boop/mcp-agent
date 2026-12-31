/**
 * Madar Media bridge — Back4App Cloud Code (Cloud Functions).
 *
 * v2.0.0 adds: memory, an agent loop, a DB-driven tool library, and a daily
 * Gemini quota guard. The approval rule is unchanged and non-negotiable: the
 * server issues an approval id + one-time token for every write, and the model
 * can never approve itself.
 *
 * Functions (POST https://parseapi.back4app.com/functions/<name>):
 *   health | tools | callTool | chat | chatState | chatEnd
 *   approve | deny | memoryExport
 *   toolAdd | toolTest | toolSetEnabled | toolDelete
 */

const crypto = require("crypto");
const https = require("https");
const http = require("http");
const { URL } = require("url");

const VERSION = "2.0.0";
const APPROVAL_TTL_SECONDS = 300;
const MAX_READ_BYTES = 200000;
const MAX_MEMORY_CHARS = 8000;
const MEMORY_PROMPT_CHARS = 3500;
const MAX_TOOL_CALLS_PER_MESSAGE = 6;
const MAX_MODEL_CALLS_PER_REQUEST = 2;
const DEFAULT_DAILY_LIMIT = 250;
const TOOL_TIMEOUT_MS = 8000;

// ---------- HTTP (works on any Node version; no fetch dependency) ----------

function httpRequest(url, options) {
  return new Promise(function (resolve, reject) {
    let target;
    try {
      target = new URL(url);
    } catch (e) {
      return reject(new Error("عنوان غير صالح: " + url));
    }
    const lib = target.protocol === "http:" ? http : https;
    const body = options && options.body ? Buffer.from(options.body, "utf8") : null;
    const headers = Object.assign({ "user-agent": "MadarMediaBridge/2.0" }, (options && options.headers) || {});
    if (body) headers["content-length"] = String(body.length);

    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "http:" ? 80 : 443),
        path: target.pathname + (target.search || ""),
        method: (options && options.method) || "GET",
        headers: headers,
      },
      function (res) {
        const chunks = [];
        res.on("data", function (c) {
          chunks.push(c);
        });
        res.on("end", function () {
          resolve({
            status: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.setTimeout(TOOL_TIMEOUT_MS, function () {
      req.destroy(new Error("انتهت مهلة الطلب"));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

// ---------- builtin tools ----------

const BUILTIN_TOOLS = [
  {
    name: "read_note",
    kind: "read",
    requires_approval: false,
    builtin: true,
    enabled: true,
    description: "قراءة محتوى ملف ملاحظة من مساحة العمل.",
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
    builtin: true,
    enabled: true,
    description: "عرض قائمة الملفات الموجودة في مساحة العمل.",
    parameters: { type: "OBJECT", properties: {}, required: [] },
  },
  {
    name: "append_task",
    kind: "write",
    requires_approval: true,
    builtin: true,
    enabled: true,
    description: "إضافة مهمة جديدة في نهاية ملف مهام (تعديل يحتاج موافقة).",
    parameters: {
      type: "OBJECT",
      properties: {
        filename: { type: "STRING", description: "اسم الملف مثل tasks.md" },
        task: { type: "STRING", description: "نص المهمة" },
      },
      required: ["filename", "task"],
    },
  },
  {
    name: "memory_read",
    kind: "read",
    requires_approval: false,
    builtin: true,
    enabled: true,
    description: "قراءة قسم من ذاكرة المساعد (profile / preferences / projects / recent).",
    parameters: {
      type: "OBJECT",
      properties: { section: { type: "STRING", description: "اسم القسم، أو اتركه فاضي للكل" } },
      required: [],
    },
  },
  {
    name: "memory_append",
    kind: "write",
    requires_approval: false,
    builtin: true,
    enabled: true,
    append_only: true,
    description:
      "إضافة سطر جديد لذاكرة المساعد (إضافة فقط، مفيش مسح ولا استبدال). استخدمها لما تعرف حاجة عن المستخدم تستاهل تفتكرها.",
    parameters: {
      type: "OBJECT",
      properties: {
        section: { type: "STRING", description: "profile / preferences / projects / recent" },
        text: { type: "STRING", description: "السطر اللي هيتخزن" },
      },
      required: ["section", "text"],
    },
  },
  {
    name: "memory_replace",
    kind: "write",
    requires_approval: true,
    builtin: true,
    enabled: true,
    description: "استبدال محتوى قسم في الذاكرة بالكامل (بيحتاج موافقة).",
    parameters: {
      type: "OBJECT",
      properties: {
        section: { type: "STRING" },
        content: { type: "STRING", description: "المحتوى الجديد كامل" },
      },
      required: ["section", "content"],
    },
  },
];

const BUILTIN_BY_NAME = {};
BUILTIN_TOOLS.forEach(function (t) {
  BUILTIN_BY_NAME[t.name] = t;
});

const HELP_REPLY =
  "أنا مساعد بيشتغل على أدوات.\n" +
  "• «اعرض الملفات» لقائمة الملفات.\n" +
  "• «اقرأ notes.md» لقراءة ملف.\n" +
  "• «أضف مهمة في tasks.md: مراجعة التقرير» (هيطلب موافقتك الأول).\n" +
  "• «افتكر إن…» هيتخزن في الذاكرة.";

const WRITE_VERBS = ["أضف", "اضف", "ضيف", "إضافة", "اضافه", "سجل", "اكتب مهمة"];
const LIST_WORDS = ["الملفات", "قائمة الملفات", "ايه الموجود", "إيه الموجود", "اعرض الملفات", "وريني الملفات"];
const READ_VERBS = ["اقرأ", "اقرا", "اعرض", "افتح", "وريني", "قولي محتوى", "إيه في", "ايه في", "محتوى"];
const REMEMBER_VERBS = ["افتكر", "أفتكر", "تفتكر", "خزّن", "خزن", "احفظ", "سجل في الذاكرة"];
const FILLERS = ["مهمة جديدة", "مهمه جديدة", "مهمة", "مهمه", "في", "فى", "جوه", "على", "إلى", "الى", "بعنوان", "باسم"];
const FILE_RE = /([\w\u0600-\u06FF._-]+\.(?:md|txt|json|log|csv))/;

// ---------- config ----------

async function configValue(name) {
  if (process.env[name]) return process.env[name];
  try {
    const query = new Parse.Query("Setting");
    query.equalTo("key", name);
    const row = await query.first({ useMasterKey: true });
    if (row) return row.get("value");
  } catch (e) {}
  try {
    const config = await Parse.Config.get();
    const value = config.get(name);
    if (value !== undefined) return value;
  } catch (e) {}
  return undefined;
}

async function setConfigValue(name, value) {
  const query = new Parse.Query("Setting");
  query.equalTo("key", name);
  let row = await query.first({ useMasterKey: true });
  if (!row) {
    row = new Parse.Object("Setting");
    row.set("key", name);
  }
  row.set("value", value);
  await row.save(null, { useMasterKey: true });
  return row;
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

function trim(value, max) {
  const text = String(value || "");
  return text.length > max ? text.slice(0, max) + "\n[تم قطع العرض]" : text;
}

// ---------- notes ----------

async function getNote(filename) {
  const query = new Parse.Query("Note");
  query.equalTo("filename", filename);
  return query.first({ useMasterKey: true });
}

async function readNote(filename) {
  const note = await getNote(filename);
  if (!note) return "الملف غير موجود: " + filename;
  return trim(note.get("content") || "", MAX_READ_BYTES);
}

async function listNotes() {
  const query = new Parse.Query("Note");
  query.ascending("filename");
  query.limit(200);
  const notes = await query.find({ useMasterKey: true });
  if (!notes.length) return "مساحة العمل فاضية.";
  return notes
    .map(function (n) {
      return "- " + n.get("filename");
    })
    .join("\n");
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

// ---------- memory ----------

const MEMORY_SECTIONS = ["profile", "preferences", "projects", "recent"];

async function getMemoryRow(section) {
  const query = new Parse.Query("Memory");
  query.equalTo("section", section);
  return query.first({ useMasterKey: true });
}

async function memoryAppend(sectionRaw, textRaw) {
  const section = MEMORY_SECTIONS.indexOf(String(sectionRaw || "").trim()) !== -1 ? String(sectionRaw).trim() : "recent";
  const text = String(textRaw || "").trim();
  if (!text) throw new Error("النص مطلوب");
  const line = "- " + text.replace(/\s+/g, " ");
  let row = await getMemoryRow(section);
  if (!row) {
    row = new Parse.Object("Memory");
    row.set("section", section);
    row.set("content", "");
  }
  let content = (row.get("content") || "") + (row.get("content") ? "\n" : "") + line;
  if (content.length > MAX_MEMORY_CHARS) content = content.slice(content.length - MAX_MEMORY_CHARS);
  row.set("content", content);
  await row.save(null, { useMasterKey: true });
  return "اتخزنت في الذاكرة (" + section + ").";
}

async function memoryReplace(sectionRaw, contentRaw) {
  const section = MEMORY_SECTIONS.indexOf(String(sectionRaw || "").trim()) !== -1 ? String(sectionRaw).trim() : "recent";
  let row = await getMemoryRow(section);
  if (!row) {
    row = new Parse.Object("Memory");
    row.set("section", section);
  }
  row.set("content", String(contentRaw || "").slice(0, MAX_MEMORY_CHARS));
  await row.save(null, { useMasterKey: true });
  return "تم استبدال قسم " + section + ".";
}

async function memoryRead(sectionRaw) {
  const section = String(sectionRaw || "").trim();
  if (section) {
    const row = await getMemoryRow(section);
    return row ? row.get("content") || "(فاضي)" : "مفيش قسم بالاسم ده.";
  }
  const rows = await new Parse.Query("Memory").find({ useMasterKey: true });
  if (!rows.length) return "(الذاكرة فاضية)";
  return rows
    .map(function (r) {
      return "## " + r.get("section") + "\n" + (r.get("content") || "");
    })
    .join("\n\n");
}

async function memoryBlock() {
  const rows = await new Parse.Query("Memory").find({ useMasterKey: true });
  if (!rows.length) return "(لسه مفيش ذاكرة)";
  const parts = [];
  MEMORY_SECTIONS.forEach(function (section) {
    const row = rows.find(function (r) {
      return r.get("section") === section;
    });
    if (row && row.get("content")) parts.push(section + ":\n" + row.get("content"));
  });
  return trim(parts.join("\n\n"), MEMORY_PROMPT_CHARS);
}

// ---------- tool library (DB-driven) ----------

function normalizeParams(params) {
  if (!params || typeof params !== "object") return { type: "OBJECT", properties: {}, required: [] };
  const out = { type: "OBJECT", properties: {}, required: Array.isArray(params.required) ? params.required : [] };
  const source = params.properties && typeof params.properties === "object" ? params.properties : {};
  Object.keys(source).forEach(function (key) {
    const value = source[key] || {};
    out.properties[key] = {
      type: String(value.type || "STRING").toUpperCase(),
      description: value.description ? String(value.description) : undefined,
    };
  });
  return out;
}

/**
 * Approval is decided by the row, and the default is ALWAYS "needs approval".
 * A dynamic tool can only be read-only without approval when its method is
 * GET/HEAD and the row explicitly says needs_approval = false.
 */
function resolveApproval(row) {
  const method = String(row.method || "GET").toUpperCase();
  const explicit = row.needs_approval;
  if (method !== "GET" && method !== "HEAD") return true;
  if (explicit === true) return true;
  if (explicit === false) return false;
  return true;
}

function rowToTool(row) {
  const method = String(row.method || "GET").toUpperCase();
  return {
    name: String(row.name || ""),
    kind: resolveApproval(row) ? "write" : "read",
    requires_approval: resolveApproval(row),
    builtin: false,
    enabled: row.enabled !== false,
    description: String(row.description || row.name || ""),
    method: method,
    endpoint: String(row.endpoint || ""),
    auth_ref: row.auth_ref ? String(row.auth_ref) : null,
    parameters: normalizeParams(row.params),
    dynamic: true,
  };
}

async function loadDynamicRows(includeDisabled) {
  const query = new Parse.Query("ToolDef");
  query.ascending("name");
  query.limit(200);
  if (!includeDisabled) query.notEqualTo("enabled", false);
  return query.find({ useMasterKey: true });
}

async function toolRegistry(includeDisabled) {
  const registry = {};
  BUILTIN_TOOLS.forEach(function (t) {
    registry[t.name] = t;
  });
  try {
    const rows = await loadDynamicRows(includeDisabled);
    rows.forEach(function (row) {
      const tool = rowToTool({
        name: row.get("name"),
        method: row.get("method"),
        endpoint: row.get("endpoint"),
        description: row.get("description"),
        params: row.get("params"),
        needs_approval: row.get("needsApproval"),
        auth_ref: row.get("authRef"),
        enabled: row.get("enabled"),
      });
      if (tool.name && !registry[tool.name]) registry[tool.name] = tool;
    });
  } catch (e) {}
  return registry;
}

async function runDynamicTool(tool, args) {
  if (!tool.endpoint) throw new Error("الأداة " + tool.name + " مش متظبطة (endpoint فاضي)");
  const method = String(tool.method || "GET").toUpperCase();
  const headers = { accept: "application/json" };
  let body;
  let url = tool.endpoint;
  const payload = args && typeof args === "object" ? args : {};

  if (tool.auth_ref) {
    const secret = await configValue(tool.auth_ref);
    if (!secret) throw new Error("الأداة " + tool.name + " محتاجة سر " + tool.auth_ref + " ومش موجود");
    headers.authorization = String(secret).indexOf("Bearer ") === 0 ? String(secret) : "Bearer " + secret;
  }

  if (method === "GET" || method === "HEAD") {
    const query = Object.keys(payload)
      .filter(function (k) {
        return payload[k] !== undefined && payload[k] !== null;
      })
      .map(function (k) {
        return encodeURIComponent(k) + "=" + encodeURIComponent(String(payload[k]));
      })
      .join("&");
    if (query) url += (url.indexOf("?") === -1 ? "?" : "&") + query;
  } else {
    headers["content-type"] = "application/json";
    body = JSON.stringify(payload);
  }

  const response = await httpRequest(url, { method: method, headers: headers, body: body });
  const text = trim(response.text, 4000);
  if (!response.ok) throw new Error("الأداة ردت بـ HTTP " + response.status + ": " + text.slice(0, 200));
  return text || "(رد فاضي)";
}

// ---------- execution ----------

async function runTool(name, args) {
  if (name === "read_note") return readNote(cleanFilename(args.filename));
  if (name === "list_notes") return listNotes();
  if (name === "append_task") return appendTask(cleanFilename(args.filename), args.task);
  if (name === "memory_read") return memoryRead(args.section);
  if (name === "memory_append") return memoryAppend(args.section, args.text);
  if (name === "memory_replace") return memoryReplace(args.section, args.content);

  const registry = await toolRegistry(false);
  const tool = registry[name];
  if (tool && tool.dynamic) return runDynamicTool(tool, args || {});
  throw new Error("أداة غير معروفة أو معطّلة: " + name);
}

async function audit(event, fields) {
  try {
    const entry = new Parse.Object("AuditLog");
    entry.set("event", event);
    entry.set("fields", fields || {});
    await entry.save(null, { useMasterKey: true });
  } catch (e) {}
}

// ---------- approvals ----------

async function createApproval(tool, args, userMessage, conversationId) {
  const id = "apr_" + crypto.randomBytes(8).toString("hex");
  const token = crypto
    .randomBytes(32)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const obj = new Parse.Object("Approval");
  obj.set("approvalId", id);
  obj.set("token", token);
  obj.set("toolName", tool.name);
  obj.set("arguments", args || {});
  obj.set("userMessage", userMessage || "");
  obj.set("conversationId", conversationId || "");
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
    conversation_id: conversationId || "",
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

// ---------- quota ----------

function todayKey() {
  const now = new Date(Date.now() + 2 * 60 * 60 * 1000); // Africa/Cairo, UTC+2
  return now.toISOString().slice(0, 10);
}

async function quotaStatus() {
  const limitRaw = await configValue("DAILY_LIMIT");
  const limit = Number(limitRaw) > 0 ? Number(limitRaw) : DEFAULT_DAILY_LIMIT;
  const query = new Parse.Query("Usage");
  query.equalTo("day", todayKey());
  const row = await query.first({ useMasterKey: true });
  const used = row ? Number(row.get("geminiCalls") || 0) : 0;
  return { day: todayKey(), used: used, limit: limit, exhausted: used >= limit };
}

async function quotaIncrement() {
  const query = new Parse.Query("Usage");
  query.equalTo("day", todayKey());
  let row = await query.first({ useMasterKey: true });
  if (!row) {
    row = new Parse.Object("Usage");
    row.set("day", todayKey());
    row.set("geminiCalls", 0);
  }
  row.set("geminiCalls", Number(row.get("geminiCalls") || 0) + 1);
  await row.save(null, { useMasterKey: true });
}

// ---------- conversations ----------

async function loadConversation(convId) {
  if (!convId) return null;
  const query = new Parse.Query("Conversation");
  query.equalTo("convId", String(convId));
  return query.first({ useMasterKey: true });
}

async function saveConversation(conv, convId, turns, extra) {
  let row = conv;
  if (!row) {
    row = new Parse.Object("Conversation");
    row.set("convId", String(convId));
  }
  row.set("turns", turns.slice(-20));
  if (extra) {
    Object.keys(extra).forEach(function (k) {
      row.set(k, extra[k]);
    });
  }
  await row.save(null, { useMasterKey: true });
  return row;
}

function newConvId() {
  return "c_" + crypto.randomBytes(9).toString("hex");
}

// ---------- router (no key) ----------

function fallbackDecide(message) {
  const text = String(message || "").trim();
  const match = text.match(FILE_RE);
  const filename = match ? match[1] : undefined;

  if (REMEMBER_VERBS.some(function (v) {
    return text.indexOf(v) !== -1;
  })) {
    const verb = REMEMBER_VERBS.find(function (v) {
      return text.indexOf(v) !== -1;
    });
    const rest = text.split(verb)[1] || "";
    return {
      action: "tool",
      tool_name: "memory_append",
      arguments: { section: "recent", text: cleanTask(rest) || text },
    };
  }
  if (WRITE_VERBS.some(function (v) {
    return text.indexOf(v) !== -1;
  })) {
    let task = text;
    const verb = WRITE_VERBS.find(function (v) {
      return task.indexOf(v) !== -1;
    });
    if (verb) task = task.split(verb)[1] || "";
    if (filename) task = task.replace(filename, "");
    return {
      action: "tool",
      tool_name: "append_task",
      arguments: { filename: filename || "tasks.md", task: cleanTask(task) || text },
    };
  }
  if (LIST_WORDS.some(function (w) {
    return text.toLowerCase().indexOf(w) !== -1;
  })) {
    return { action: "tool", tool_name: "list_notes", arguments: {} };
  }
  if (READ_VERBS.some(function (v) {
    return text.indexOf(v) !== -1;
  })) {
    return { action: "tool", tool_name: "read_note", arguments: { filename: filename || "notes.md" } };
  }
  if (filename && (text.indexOf("ملف") !== -1 || text.indexOf("note") !== -1)) {
    return { action: "tool", tool_name: "read_note", arguments: { filename: filename } };
  }
  return { action: "reply", reply: HELP_REPLY };
}

// ---------- gemini ----------

function systemInstruction(memory) {
  return (
    "أنت «مدار»، مساعد عربي بيشتغل بأدوات. اتكلم مصري قصير ومباشر.\n" +
    "قواعد صارمة:\n" +
    "1) متقولش إنك عملت حاجة قبل ما الأداة تتنفذ فعلاً. أي كتابة أو مسح بياخد موافقة المستخدم — متدّعيش إنك وافقت على نفسك.\n" +
    "2) لو محتاج معلومة من أداة نادِها. لو عرفت حاجة عن المستخدم تستاهل تفتكرها نادِ memory_append.\n" +
    "3) لو الأداة رجّعت خطأ، قول السبب بصراحة من غير تلفيق.\n" +
    "4) متفبركش ملفات أو بيانات مش موجودة في نتيجة أداة.\n\n" +
    "ذاكرة المستخدم:\n" +
    memory
  );
}

async function geminiCall(contents, toolList, apiKey, model) {
  const turns = (contents.turns || []).map(function (t) {
    return { role: t.role === "model" ? "model" : "user", parts: [{ text: String(t.text || "") }] };
  });
  const body = {
    system_instruction: { parts: [{ text: contents.system }] },
    contents: turns,
    tools: [
      {
        function_declarations: toolList.map(function (t) {
          return { name: t.name, description: t.description, parameters: t.parameters };
        }),
      },
    ],
  };
  const response = await httpRequest(
    "https://generativelanguage.googleapis.com/v1beta/models/" +
      (model || "gemini-2.5-flash") +
      ":generateContent",
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
    }
  );
  if (!response.ok) {
    const err = new Error("Gemini " + response.status + ": " + response.text.slice(0, 200));
    err.geminiStatus = response.status;
    throw err;
  }
  const data = JSON.parse(response.text);
  const parts =
    (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const callPart = parts.find(function (p) {
    return p.functionCall;
  });
  if (callPart) {
    return { type: "tool", name: callPart.functionCall.name, args: callPart.functionCall.args || {} };
  }
  const text = parts
    .filter(function (p) {
      return typeof p.text === "string";
    })
    .map(function (p) {
      return p.text;
    })
    .join("")
    .trim();
  return { type: "reply", text: text || HELP_REPLY };
}

// ---------- the loop ----------

function quotaReply(quota) {
  return (
    "خلصت طلبات النهاردة (" + quota.used + "/" + quota.limit + "). " +
    "هيرجع يشتغل بكرة تلقائيًا. لو محتاج أكتر، قوللي وأنا أرفع السقف."
  );
}

/**
 * One user turn. At most MAX_MODEL_CALLS_PER_REQUEST model calls per request;
 * if the model still wants another tool after that, the response carries
 * continue_required so the app asks again. State lives in Conversation.
 */
async function runTurn(params) {
  const message = String(params.message || "").trim();
  const isContinue = Boolean(params.continue);
  const registry = await toolRegistry(false);
  const tools = Object.keys(registry).map(function (k) {
    return registry[k];
  });

  let conv = await loadConversation(params.conversation_id);
  const convId = params.conversation_id || (conv ? conv.get("convId") : newConvId());
  let turns = (conv && conv.get("turns")) || [];
  let toolCalls = Number((conv && conv.get("toolCalls")) || 0);

  if (!isContinue) {
    if (!message) throw new Error("message مطلوب");
    turns = turns.concat([{ role: "user", text: message }]);
    toolCalls = 0;
  } else if (!turns.length) {
    throw new Error("مفيش محادثة ناقصة تكملها");
  }

  const apiKey = await configValue("GEMINI_API_KEY");
  const model = await configValue("GEMINI_MODEL");
  const quota = await quotaStatus();
  if (apiKey && quota.exhausted) {
    await saveConversation(conv, convId, turns, { toolCalls: toolCalls });
    return { status: "quota", reply: quotaReply(quota), conversation_id: convId, quota: quota };
  }

  // --- no key: single-shot router ---
  if (!apiKey) {
    const decision = fallbackDecide(message || lastUserText(turns));
    if (decision.action === "reply") {
      turns = turns.concat([{ role: "model", text: decision.reply }]);
      await saveConversation(conv, convId, turns, { toolCalls: 0 });
      await audit("chat_reply", { engine: "fallback" });
      return { status: "reply", reply: decision.reply, engine: "fallback", conversation_id: convId, quota: quota };
    }
    const tool = registry[decision.tool_name];
    if (!tool) {
      const reply = HELP_REPLY + "\n\n(من غير مفتاح ذكاء مش هقدر أفكر في طلبات معقدة.)";
      turns = turns.concat([{ role: "model", text: reply }]);
      await saveConversation(conv, convId, turns, { toolCalls: 0 });
      return { status: "reply", reply: reply, engine: "fallback", conversation_id: convId };
    }
    if (tool.requires_approval) {
      const payload = await createApproval(tool, decision.arguments || {}, message, convId);
      await saveConversation(conv, convId, turns, { toolCalls: 1, pendingApprovalId: payload.approval.id });
      payload.engine = "fallback";
      payload.quota = quota;
      return payload;
    }
    const result = await runTool(tool.name, decision.arguments || {});
    turns = turns.concat([
      { role: "model", text: "(أداة: " + tool.name + ")" },
      { role: "user", text: "نتيجة الأداة: " + result },
    ]);
    await saveConversation(conv, convId, turns, { toolCalls: 1 });
    await audit("tool_executed", { tool: tool.name, engine: "fallback" });
    return {
      status: "executed",
      tool_name: tool.name,
      arguments: decision.arguments || {},
      result: result,
      reply: result,
      engine: "fallback",
      conversation_id: convId,
      quota: quota,
    };
  }

  // --- with key: real loop ---
  const memory = await memoryBlock();
  let modelCalls = 0;
  let lastToolResult = null;

  while (modelCalls < MAX_MODEL_CALLS_PER_REQUEST) {
    if (toolCalls >= MAX_TOOL_CALLS_PER_MESSAGE) {
      const reply = "وقفت هنا: وصلت الحد الأقصى (" + MAX_TOOL_CALLS_PER_MESSAGE + " استدعاءات أدوات) للرسالة الواحدة. قوللي أكمل إزاي.";
      turns = turns.concat([{ role: "model", text: reply }]);
      await saveConversation(conv, convId, turns, { toolCalls: toolCalls });
      return { status: "reply", reply: reply, engine: "gemini", conversation_id: convId, quota: quota };
    }

    await quotaIncrement();
    modelCalls += 1;
    let step;
    try {
      step = await geminiCall({ system: systemInstruction(memory), turns: turns }, tools, apiKey, model);
    } catch (error) {
      const status = error.geminiStatus;
      if (status === 429) {
        const q = await quotaStatus();
        const reply = quotaReply({ used: q.limit, limit: q.limit });
        turns = turns.concat([{ role: "model", text: reply }]);
        await saveConversation(conv, convId, turns, { toolCalls: toolCalls });
        return { status: "quota", reply: reply, engine: "gemini", conversation_id: convId };
      }
      const decision = fallbackDecide(message);
      const reply =
        decision.action === "reply"
          ? decision.reply + "\n\n(تعذر الوصول للموديل: " + String(error.message || error).slice(0, 120) + ")"
          : HELP_REPLY;
      turns = turns.concat([{ role: "model", text: reply }]);
      await saveConversation(conv, convId, turns, { toolCalls: toolCalls });
      return { status: "reply", reply: reply, engine: "fallback", conversation_id: convId, gemini_error: String(error.message || error).slice(0, 200) };
    }

    if (step.type === "reply") {
      turns = turns.concat([{ role: "model", text: step.text }]);
      await saveConversation(conv, convId, turns, { toolCalls: toolCalls });
      await audit("chat_reply", { engine: "gemini" });
      return { status: "reply", reply: step.text, engine: "gemini", conversation_id: convId, quota: quota };
    }

    const tool = registry[step.name];
    if (!tool) {
      turns = turns.concat([
        { role: "model", text: "(طلب أداة غير موجودة: " + step.name + ")" },
        { role: "user", text: "الأداة " + step.name + " غير متاحة. اختار أداة موجودة أو رد على المستخدم." },
      ]);
      continue;
    }

    toolCalls += 1;

    if (tool.requires_approval) {
      const payload = await createApproval(tool, step.args, message || lastUserText(turns), convId);
      turns = turns.concat([{ role: "model", text: "(طلب تنفيذ " + tool.name + " — مستني موافقة)" }]);
      await saveConversation(conv, convId, turns, { toolCalls: toolCalls, pendingApprovalId: payload.approval.id });
      payload.engine = "gemini";
      payload.quota = quota;
      return payload;
    }

    let result;
    try {
      result = await runTool(tool.name, step.args || {});
    } catch (error) {
      result = "خطأ: " + String(error.message || error);
    }
    lastToolResult = { name: tool.name, result: result };
    await audit("tool_executed", { tool: tool.name, engine: "gemini" });
    turns = turns.concat([
      { role: "model", text: "(استخدمت أداة " + tool.name + ")" },
      { role: "user", text: "نتيجة " + tool.name + ":\n" + result },
    ]);
  }

  await saveConversation(conv, convId, turns, { toolCalls: toolCalls });
  return {
    status: "continue",
    reply: lastToolResult ? "نتيجة " + lastToolResult.name + ": " + lastToolResult.result : "بكمل…",
    conversation_id: convId,
    continue_required: true,
    engine: "gemini",
    quota: quota,
  };
}

function lastUserText(turns) {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "user" && String(turns[i].text || "").indexOf("نتيجة ") !== 0) return turns[i].text;
  }
  return "";
}

// ---------- cloud functions ----------

function authError(req) {
  return (async function () {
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
  const registry = await toolRegistry(false);
  const quota = await quotaStatus();
  return {
    status: "ok",
    version: VERSION,
    gemini: apiKey ? "configured" : "missing",
    engine: apiKey ? "gemini" : "fallback",
    tools: Object.keys(registry),
    auth_configured: Boolean(token),
    quota: quota,
  };
});

Parse.Cloud.define("tools", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const apiKey = await configValue("GEMINI_API_KEY");
  const registry = await toolRegistry(true);
  return {
    tools: Object.keys(registry).map(function (k) {
      return registry[k];
    }),
    engine: apiKey ? "gemini" : "fallback",
  };
});

Parse.Cloud.define("callTool", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const registry = await toolRegistry(false);
  const tool = registry[params.tool_name];
  if (!tool) fail(404, "أداة غير معروفة: " + params.tool_name);
  if (tool.requires_approval) return await createApproval(tool, params.arguments, "/tools/call: " + tool.name, "");
  const result = await runTool(tool.name, params.arguments || {});
  await audit("tool_executed", { tool: tool.name, kind: tool.kind });
  return { status: "executed", tool_name: tool.name, result: result, reply: result };
});

Parse.Cloud.define("chat", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  return await runTurn(req.params || {});
});

Parse.Cloud.define("chatState", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const conv = await loadConversation((req.params || {}).conversation_id);
  if (!conv) return { status: "empty", conversation_id: "" };
  const turns = conv.get("turns") || [];
  const last = turns.length ? turns[turns.length - 1] : null;
  return {
    status: "ok",
    conversation_id: conv.get("convId"),
    turns: turns.length,
    tool_calls: Number(conv.get("toolCalls") || 0),
    pending_approval_id: conv.get("pendingApprovalId") || null,
    last_reply: last && last.role === "model" ? last.text : "",
  };
});

/** Called when the chat screen closes: one model call turns the session into memory lines. */
Parse.Cloud.define("chatEnd", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const conv = await loadConversation(params.conversation_id);
  if (!conv) return { status: "ok", remembered: 0 };
  const turns = conv.get("turns") || [];
  const userLines = turns
    .filter(function (t) {
      return t.role === "user" && String(t.text || "").indexOf("نتيجة ") !== 0;
    })
    .map(function (t) {
      return t.text;
    })
    .slice(-10);
  if (!userLines.length) return { status: "ok", remembered: 0 };

  const apiKey = await configValue("GEMINI_API_KEY");
  if (!apiKey) return { status: "ok", remembered: 0, note: "من غير مفتاح مفيش تلخيص للجلسة" };
  const quota = await quotaStatus();
  if (quota.exhausted) return { status: "ok", remembered: 0, note: "خلصت طلبات النهاردة" };

  const prompt =
    "دي رسائل المستخدم في جلسة. استخرج منها ١-٣ حقائق دائمة تستاهل تتخزن في ذاكرة المساعد (تفضيلات، مشاريع، قرارات). " +
    "لو مفيش حاجة دائمة اكتب: لا شيء. اكتب كل حقيقة في سطر يبدأ بـ «- ».\n\n" +
    userLines.join("\n");
  try {
    await quotaIncrement();
    const step = await geminiCall(
      { system: "أنت بتلخص جلسة لسطور ذاكرة قصيرة بالعربي.", turns: [{ role: "user", text: prompt }] },
      [],
      apiKey,
      await configValue("GEMINI_MODEL")
    );
    const text = step.type === "reply" ? step.text : "";
    const lines = text
      .split("\n")
      .map(function (l) {
        return l.replace(/^[\-\*\d.\s]+/, "").trim();
      })
      .filter(function (l) {
        return l.length > 3 && l !== "لا شيء";
      })
      .slice(0, 3);
    for (const line of lines) await memoryAppend("recent", line);
    await saveConversation(conv, conv.get("convId"), turns, { pendingApprovalId: null });
    return { status: "ok", remembered: lines.length };
  } catch (e) {
    return { status: "ok", remembered: 0, note: String(e.message || e).slice(0, 120) };
  }
});

Parse.Cloud.define("approve", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const approval = await consumeApproval(params.approval_id, params.approval_token);
  const toolName = approval.get("toolName");
  const args = approval.get("arguments") || {};
  const convId = approval.get("conversationId") || "";
  let result;
  try {
    result = await runTool(toolName, args);
  } catch (error) {
    result = "خطأ: " + String(error.message || error);
  }
  await audit("tool_executed", { tool: toolName, approved: true, approval_id: approval.get("approvalId") });

  // Continue the loop: hand the result back to the model once.
  const conv = await loadConversation(convId);
  if (conv && convId) {
    let turns = (conv.get("turns") || []).concat([{ role: "user", text: "نتيجة " + toolName + ":\n" + result }]);
    await saveConversation(conv, convId, turns, { pendingApprovalId: null });
    const apiKey = await configValue("GEMINI_API_KEY");
    const quota = await quotaStatus();
    if (apiKey && !quota.exhausted) {
      try {
        await quotaIncrement();
        const registry = await toolRegistry(false);
        const tools = Object.keys(registry).map(function (k) {
          return registry[k];
        });
        const step = await geminiCall(
          { system: systemInstruction(await memoryBlock()), turns: turns },
          tools,
          apiKey,
          await configValue("GEMINI_MODEL")
        );
        if (step.type === "reply") {
          turns = turns.concat([{ role: "model", text: step.text }]);
          await saveConversation(conv, convId, turns, {});
          return {
            status: "executed",
            tool_name: toolName,
            arguments: args,
            result: result,
            reply: step.text,
            engine: "gemini",
            conversation_id: convId,
          };
        }
        if (registry[step.name] && registry[step.name].requires_approval) {
          const payload = await createApproval(registry[step.name], step.args, "بعد موافقة " + toolName, convId);
          payload.result = result;
          payload.tool_name = toolName;
          payload.engine = "gemini";
          return payload;
        }
        if (registry[step.name]) {
          const second = await runTool(step.name, step.args || {});
          return {
            status: "executed",
            tool_name: step.name,
            arguments: step.args || {},
            result: second,
            reply: second,
            engine: "gemini",
            conversation_id: convId,
          };
        }
      } catch (e) {
        // fall through to the plain result
      }
    }
  }

  return {
    status: "executed",
    tool_name: toolName,
    arguments: args,
    result: result,
    reply: result,
    conversation_id: convId,
  };
});

Parse.Cloud.define("deny", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const params = req.params || {};
  const approval = await consumeApproval(params.approval_id, params.approval_token);
  await audit("approval_denied", { tool: approval.get("toolName"), approval_id: approval.get("approvalId") });
  const convId = approval.get("conversationId") || "";
  if (convId) {
    const conv = await loadConversation(convId);
    if (conv) await saveConversation(conv, convId, conv.get("turns") || [], { pendingApprovalId: null });
  }
  return { status: "denied", reply: "تم رفض التنفيذ، ومفيش أي تغيير حصل في الملفات.", conversation_id: convId };
});

Parse.Cloud.define("memoryExport", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const rows = await new Parse.Query("Memory").find({ useMasterKey: true });
  const sections = {};
  rows.forEach(function (r) {
    sections[r.get("section")] = r.get("content") || "";
  });
  await audit("memory_export", { sections: Object.keys(sections).length });
  return {
    status: "ok",
    exported_at: new Date().toISOString(),
    app: "Madar Media",
    version: VERSION,
    sections: sections,
  };
});


// ---------- daily review ----------
// The agent looks at its own last 24h and PROPOSES changes. It can propose a
// new tool, a memory line, or a prompt note. It cannot change the approval
// logic, cannot create a tool that skips approval, and cannot deploy anything.
// Every applied proposal goes through the same server-issued approval.

const REVIEW_KINDS = ["add_tool", "memory_append", "prompt_note"];
const FORBIDDEN_REVIEW_KINDS = ["approval_change", "disable_approval", "deploy", "delete_tool", "code"];

async function lastReviewAt() {
  const query = new Parse.Query("Review");
  query.descending("createdAt");
  const row = await query.first({ useMasterKey: true });
  return row ? row.createdAt : null;
}

async function gatherReviewInput() {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const logs = await new Parse.Query("AuditLog").greaterThan("createdAt", since).limit(200).find({ useMasterKey: true });
  const convs = await new Parse.Query("Conversation").greaterThan("updatedAt", since).limit(100).find({ useMasterKey: true });
  const registry = await toolRegistry(true);
  const rows = await new Parse.Query("ToolDef").limit(100).find({ useMasterKey: true });

  const counts = {};
  const failures = [];
  logs.forEach(function (l) {
    const event = String(l.get("event") || "");
    counts[event] = (counts[event] || 0) + 1;
    const fields = l.get("fields") || {};
    if (fields && typeof fields === "object" && fields.error) failures.push(String(fields.error).slice(0, 120));
  });

  const toolErrors = convs.reduce(function (acc, c) {
    const turns = c.get("turns") || [];
    turns.forEach(function (t) {
      if (String(t.text || "").indexOf("خطأ") === 0) acc.push(String(t.text).slice(0, 120));
    });
    return acc;
  }, []);

  return {
    logs_seen: logs.length,
    window_hours: 24,
    events: counts,
    conversations: convs.length,
    failures: failures.slice(0, 10),
    tool_errors: toolErrors.slice(0, 10),
    tools: Object.keys(registry).map(function (k) {
      return { name: k, kind: registry[k].kind, builtin: !!registry[k].builtin };
    }),
    disabled_tools: rows
      .filter(function (r) {
        return r.get("enabled") === false;
      })
      .map(function (r) {
        return { name: r.get("name"), last_error: String(r.get("lastTestError") || "").slice(0, 120) };
      }),
  };
}

Parse.Cloud.define("reviewRun", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);

  const input = await gatherReviewInput();
  const activity = Object.keys(input.events).reduce(function (sum, k) {
    return sum + input.events[k];
  }, 0);

  if (!activity && !input.conversations) {
    const row = new Parse.Object("Review");
    row.set("summary", "مفيش جديد");
    row.set("proposals", []);
    row.set("status", "empty");
    row.set("input", input);
    await row.save(null, { useMasterKey: true });
    return { status: "empty", summary: "مفيش جديد", proposals: [], debug: { logs: input.logs_seen, convs: input.conversations, since: new Date(Date.now() - 86400000).toISOString() } };
  }

  const apiKey = await configValue("GEMINI_API_KEY");
  if (!apiKey) return { status: "no_key", summary: "من غير مفتاح مفيش مراجعة", proposals: [] };
  const quota = await quotaStatus();
  if (quota.exhausted) return { status: "quota", summary: "خلصت طلبات النهاردة", proposals: [] };

  const prompt =
    "دي إحصاءات آخر ٢٤ ساعة لتطبيق مساعد. اقترح تحسينات عملية فقط، ومتكررهاش.\n" +
    "أرجع JSON فقط بالشكل:\n" +
    '{"summary":"سطر واحد عربي","proposals":[{"kind":"add_tool|memory_append|prompt_note","title":"...","detail":"...","tool":{"name":"lower_snake","endpoint":"https://...","method":"GET","description":"..."}}]}\n' +
    "قواعد: ممنوع أي اقتراح يغيّر منطق الموافقة أو يعطّل أداة أو ينشر كود. أقصى ٣ اقتراحات. لو مفيش جديد summary = \"مفيش جديد\" و proposals = [].\n\n" +
    JSON.stringify(input).slice(0, 6000);

  try {
    await quotaIncrement();
    const step = await geminiCall(
      { system: "أنت بتراجع أداء مساعد وبتقترح تحسينات آمنة. JSON فقط، بدون شرح.", turns: [{ role: "user", text: prompt }] },
      [],
      apiKey,
      await configValue("GEMINI_MODEL")
    );
    const text = step.type === "reply" ? step.text : "";
    const jsonText = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    let parsed = { summary: "", proposals: [] };
    try {
      parsed = JSON.parse(jsonText);
    } catch (e) {
      parsed = { summary: text.slice(0, 120) || "مفيش جديد", proposals: [] };
    }
    const proposals = (parsed.proposals || [])
      .filter(function (p) {
        return p && REVIEW_KINDS.indexOf(String(p.kind)) !== -1;
      })
      .slice(0, 3)
      .map(function (p) {
        return { kind: String(p.kind), title: String(p.title || "").slice(0, 120), detail: String(p.detail || "").slice(0, 400), tool: p.tool || null };
      });

    const row = new Parse.Object("Review");
    row.set("summary", String(parsed.summary || "مفيش جديد").slice(0, 200));
    row.set("proposals", proposals);
    row.set("status", proposals.length ? "proposed" : "empty");
    row.set("input", input);
    await row.save(null, { useMasterKey: true });
    await audit("review_run", { proposals: proposals.length });
    return { status: proposals.length ? "proposed" : "empty", summary: row.get("summary"), proposals: proposals, review_id: row.id };
  } catch (e) {
    return { status: "error", summary: "المراجعة فشلت: " + String(e.message || e).slice(0, 120), proposals: [] };
  }
});

/** Back4App Cloud Job: runs the daily review on a schedule set in the dashboard. */
Parse.Cloud.job("dailyReview", async function (request) {
  const input = await gatherReviewInput();
  const activity = Object.keys(input.events || {}).reduce(function (sum, k) {
    return sum + (input.events[k] || 0);
  }, 0);
  if (!activity && !input.conversations) {
    request.message("مفيش جديد");
    return { status: "empty" };
  }
  // Reuse the same code path the app calls.
  const result = await Parse.Cloud.run("reviewRun", {}, { useMasterKey: true });
  request.message(result.summary || "");
  return result;
});

Parse.Cloud.define("reviewLatest", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const query = new Parse.Query("Review");
  query.descending("createdAt");
  const row = await query.first({ useMasterKey: true });
  if (!row) return { status: "none", summary: "", proposals: [] };
  return {
    status: row.get("status"),
    summary: row.get("summary"),
    proposals: row.get("proposals") || [],
    review_id: row.id,
    at: row.createdAt,
  };
});

/**
 * Applying a proposal is a write: it needs the same one-time approval token.
 * The hard limits are enforced here, not asked of the model.
 */
Parse.Cloud.define("reviewApply", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const p = req.params || {};
  const reviewId = String(p.review_id || "");
  const index = Number(p.index);
  const query = new Parse.Query("Review");
  const row = await query.get(reviewId, { useMasterKey: true });
  const proposals = row.get("proposals") || [];
  const proposal = proposals[index];
  if (!proposal) fail(404, "الاقتراح غير موجود");
  if (REVIEW_KINDS.indexOf(String(proposal.kind)) === -1 || FORBIDDEN_REVIEW_KINDS.indexOf(String(proposal.kind)) !== -1) {
    fail(400, "الاقتراح ده ممنوع: " + proposal.kind);
  }

  const tool = {
    name: "review_apply",
    kind: "write",
    requires_approval: true,
    description: "تطبيق اقتراح من المراجعة اليومية: " + proposal.title,
    parameters: { type: "OBJECT", properties: {}, required: [] },
  };
  if (!p.approval_id) {
    const payload = await createApproval(tool, { review_id: reviewId, index: index, kind: proposal.kind }, "reviewApply", "");
    payload.proposal = proposal;
    return payload;
  }
  const approval = await consumeApproval(p.approval_id, p.approval_token);
  await audit("review_applied", { kind: proposal.kind, approval_id: approval.get("approvalId") });

  if (proposal.kind === "memory_append") {
    await memoryAppend("recent", proposal.detail || proposal.title);
    return { status: "applied", kind: proposal.kind, detail: "اتضاف للذاكرة" };
  }
  if (proposal.kind === "prompt_note") {
    await memoryAppend("preferences", proposal.detail || proposal.title);
    return { status: "applied", kind: proposal.kind, detail: "اتضاف للتوجيهات" };
  }
  if (proposal.kind === "add_tool") {
    const t = proposal.tool || {};
    if (!t.name || !t.endpoint) fail(400, "الاقتراح مش فيه أداة كاملة");
    // A tool the agent proposes for itself never skips approval.
    const created = new Parse.Object("ToolDef");
    created.set("name", String(t.name));
    created.set("endpoint", String(t.endpoint));
    created.set("method", String(t.method || "GET").toUpperCase());
    created.set("description", String(t.description || t.name));
    created.set("params", t.params || { type: "OBJECT", properties: {}, required: [] });
    created.set("needsApproval", true);
    created.set("authRef", null);
    created.set("enabled", false);
    created.set("testParams", {});
    await created.save(null, { useMasterKey: true });
    const test = await selfTest(created);
    return { status: "applied", kind: proposal.kind, tool: t.name, enabled: test.ok, test: test.message };
  }
  fail(400, "نوع غير مدعوم");
});

// ---------- tool library management ----------

Parse.Cloud.define("toolAdd", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const p = req.params || {};
  const name = String(p.name || "").trim();
  const endpoint = String(p.endpoint || "").trim();
  if (!/^[a-z][a-z0-9_]{2,40}$/.test(name)) fail(400, "اسم الأداة لازم حروف إنجليزي صغيرة وأندر سكور");
  if (!/^https?:\/\//.test(endpoint)) fail(400, "endpoint لازم يبدأ بـ http:// أو https://");
  if (BUILTIN_BY_NAME[name]) fail(409, "الاسم ده محجوز لأداة أساسية");

  const method = String(p.method || "GET").toUpperCase();
  const query = new Parse.Query("ToolDef");
  query.equalTo("name", name);
  const existing = await query.first({ useMasterKey: true });
  const row = existing || new Parse.Object("ToolDef");
  row.set("name", name);
  row.set("endpoint", endpoint);
  row.set("method", method);
  row.set("description", String(p.description || name));
  row.set("params", p.params || { type: "OBJECT", properties: {}, required: [] });
  row.set("needsApproval", p.needs_approval === true ? true : p.needs_approval === false ? false : null);
  row.set("authRef", p.auth_ref ? String(p.auth_ref) : null);
  row.set("testParams", p.test_params && typeof p.test_params === "object" ? p.test_params : {});
  row.set("enabled", false); // stays off until its own test passes
  await row.save(null, { useMasterKey: true });

  const test = await selfTest(row);
  return {
    status: test.ok ? "added" : "added_but_disabled",
    tool: rowToTool({
      name: row.get("name"),
      method: row.get("method"),
      endpoint: row.get("endpoint"),
      description: row.get("description"),
      params: row.get("params"),
      needs_approval: row.get("needsApproval"),
      auth_ref: row.get("authRef"),
      enabled: row.get("enabled"),
    }),
    test: test,
  };
});

async function selfTest(row) {
  const tool = rowToTool({
    name: row.get("name"),
    method: row.get("method"),
    endpoint: row.get("endpoint"),
    description: row.get("description"),
    params: row.get("params"),
    needs_approval: row.get("needsApproval"),
    auth_ref: row.get("authRef"),
    enabled: true,
  });
  let ok = false;
  let message = "";
  try {
    const testParams = row.get("testParams") || {};
    const result = await runDynamicTool(tool, testParams);
    ok = true;
    message = "الأداة ردت بنجاح: " + String(result).slice(0, 120);
  } catch (error) {
    ok = false;
    message = String(error.message || error).slice(0, 200);
  }
  row.set("enabled", ok);
  row.set("lastTestOk", ok);
  row.set("lastTestAt", new Date());
  row.set("lastTestError", ok ? "" : message);
  await row.save(null, { useMasterKey: true });
  await audit("tool_selftest", { tool: row.get("name"), ok: ok });
  return { ok: ok, message: message };
}

Parse.Cloud.define("toolTest", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const name = String((req.params || {}).name || "");
  const query = new Parse.Query("ToolDef");
  query.equalTo("name", name);
  const row = await query.first({ useMasterKey: true });
  if (!row) fail(404, "الأداة غير موجودة");
  const test = await selfTest(row);
  return { status: test.ok ? "enabled" : "disabled", tool: name, test: test };
});

Parse.Cloud.define("toolSetEnabled", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const p = req.params || {};
  const query = new Parse.Query("ToolDef");
  query.equalTo("name", String(p.name || ""));
  const row = await query.first({ useMasterKey: true });
  if (!row) fail(404, "الأداة غير موجودة");
  row.set("enabled", p.enabled !== false);
  await row.save(null, { useMasterKey: true });
  return { status: "ok", tool: row.get("name"), enabled: row.get("enabled") };
});

Parse.Cloud.define("toolDelete", async function (req) {
  const denied = await authError(req);
  if (denied) fail(denied.status, denied.body.detail);
  const name = String((req.params || {}).name || "");
  const query = new Parse.Query("ToolDef");
  query.equalTo("name", name);
  const row = await query.first({ useMasterKey: true });
  if (!row) fail(404, "الأداة غير موجودة");
  await row.destroy({ useMasterKey: true });
  await audit("tool_deleted", { tool: name });
  return { status: "ok", tool: name, deleted: true };
});
