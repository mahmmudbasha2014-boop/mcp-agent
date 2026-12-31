package com.mahmoud.madarmedia

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class McpTool(
    val name: String,
    val description: String,
    val kind: String,
    val requiresApproval: Boolean
)

data class BridgeHealth(
    val ok: Boolean,
    val version: String,
    val engine: String,
    val toolsCount: Int
)

sealed class ChatOutcome {
    data class Reply(val text: String, val engine: String) : ChatOutcome()
    data class Continue(val text: String) : ChatOutcome()
    data class Executed(val toolName: String, val result: String, val reply: String, val engine: String) : ChatOutcome()
    data class ApprovalRequired(
        val approvalId: String,
        val approvalToken: String,
        val toolName: String,
        val arguments: String,
        val reason: String
    ) : ChatOutcome()
    data class Denied(val text: String) : ChatOutcome()
}

/**
 * Talks to the bridge, which runs as Back4App Cloud Functions:
 *   POST {baseUrl}/health | /tools | /chat | /approve | /deny
 *
 * Parse's client keys identify the app (they are public by design); the
 * bearer token identifies the user. The app never decides that something is
 * approved: the server issues an approval id + one-time token, and the app
 * only sends that token back.
 */
class AgentRepository(
    private val baseUrl: String,
    private val bearerToken: String
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    /** Server-side conversation id; the loop state lives on the bridge, not here. */
    var conversationId: String = ""
        private set

    private fun post(function: String, body: JSONObject): Request {
        val url = baseUrl.trim().trimEnd('/') + "/" + function
        return Request.Builder()
            .url(url)
            .post(body.toString().toRequestBody(jsonMedia))
            .header("Content-Type", "application/json")
            .header("X-Parse-Application-Id", ParseKeys.APP_ID)
            .header("X-Parse-REST-API-Key", ParseKeys.REST_KEY)
            .apply { if (bearerToken.isNotBlank()) header("Authorization", "Bearer ${bearerToken.trim()}") }
            .build()
    }

    private fun execute(request: Request): Pair<Int, String> {
        client.newCall(request).execute().use { response ->
            return response.code to (response.body?.string().orEmpty())
        }
    }

    private fun errorMessage(code: Int, body: String): String {
        val json = runCatching { JSONObject(body) }.getOrNull()
        val detail = json?.optString("detail").orEmpty()
        if (detail.isNotBlank()) return detail
        val parseError = json?.optString("error").orEmpty()
        if (parseError.isNotBlank()) return parseError
        return "HTTP $code"
    }

    /** Cloud Functions wrap the payload in {"result": {...}}. */
    private fun unwrap(body: String): JSONObject {
        val json = JSONObject(body)
        return json.optJSONObject("result") ?: json
    }

    suspend fun health(): Result<BridgeHealth> = withContext(Dispatchers.IO) {
        runCatching {
            val (code, body) = execute(post("health", JSONObject()))
            if (code !in 200..299) error(errorMessage(code, body))
            val json = unwrap(body)
            BridgeHealth(
                ok = json.optString("status") == "ok",
                version = json.optString("version"),
                engine = json.optString("engine", "fallback"),
                toolsCount = json.optJSONArray("tools")?.length() ?: 0
            )
        }
    }

    suspend fun fetchTools(): Result<List<McpTool>> = withContext(Dispatchers.IO) {
        runCatching {
            val (code, body) = execute(post("tools", JSONObject()))
            if (code !in 200..299) error(errorMessage(code, body))
            val arr = unwrap(body).optJSONArray("tools") ?: JSONArray()
            val tools = ArrayList<McpTool>()
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                tools.add(
                    McpTool(
                        name = item.optString("name"),
                        description = item.optString("description"),
                        kind = item.optString("kind", "read"),
                        requiresApproval = item.optBoolean("requires_approval", false)
                    )
                )
            }
            tools
        }
    }

    suspend fun chat(message: String): Result<ChatOutcome> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().put("message", message)
            if (conversationId.isNotBlank()) payload.put("conversation_id", conversationId)
            val (code, body) = execute(post("chat", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            parseOutcome(unwrap(body))
        }
    }

    /** Asks the bridge to continue the same turn after a tool result. */
    suspend fun chatContinue(): Result<ChatOutcome> = withContext(Dispatchers.IO) {
        runCatching {
            if (conversationId.isBlank()) error("مفيش محادثة جارية")
            val payload = JSONObject().put("continue", true).put("conversation_id", conversationId)
            val (code, body) = execute(post("chat", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            parseOutcome(unwrap(body))
        }
    }

    /** Session end: the bridge turns the session into memory lines. */
    suspend fun endSession() = withContext(Dispatchers.IO) {
        runCatching {
            if (conversationId.isNotBlank()) {
                execute(post("chatEnd", JSONObject().put("conversation_id", conversationId)))
            }
        }
    }

    /** The last daily review line, shown once when the app opens. */
    suspend fun reviewLatest(): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val (code, body) = execute(post("reviewLatest", JSONObject()))
            if (code !in 200..299) error(errorMessage(code, body))
            val json = unwrap(body)
            if (json.optString("status") == "none") "" else json.optString("summary")
        }
    }

    /** The user's memory as JSON text (for the export button). */
    suspend fun exportMemory(): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val (code, body) = execute(post("memoryExport", JSONObject()))
            if (code !in 200..299) error(errorMessage(code, body))
            unwrap(body).toString(2)
        }
    }

    suspend fun approve(approvalId: String, approvalToken: String): Result<ChatOutcome> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().put("approval_id", approvalId).put("approval_token", approvalToken)
            val (code, body) = execute(post("approve", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            parseOutcome(unwrap(body))
        }
    }

    suspend fun deny(approvalId: String, approvalToken: String): Result<ChatOutcome> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().put("approval_id", approvalId).put("approval_token", approvalToken)
            val (code, body) = execute(post("deny", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            ChatOutcome.Denied(unwrap(body).optString("reply", "تم الرفض."))
        }
    }

    private fun parseOutcome(json: JSONObject): ChatOutcome {
        val conv = json.optString("conversation_id")
        if (conv.isNotBlank()) conversationId = conv
        return when (json.optString("status")) {
            "continue" -> ChatOutcome.Continue(json.optString("reply", "بكمل…"))
            "quota" -> ChatOutcome.Reply(json.optString("reply", "خلصت طلبات النهاردة."), "quota")
            "approval_required" -> {
                val approval = json.optJSONObject("approval") ?: JSONObject()
                ChatOutcome.ApprovalRequired(
                    approvalId = approval.optString("id"),
                    approvalToken = approval.optString("token"),
                    toolName = approval.optString("tool_name"),
                    arguments = approval.optJSONObject("arguments")?.toString() ?: "{}",
                    reason = approval.optString("reason")
                )
            }
            "executed" -> ChatOutcome.Executed(
                toolName = json.optString("tool_name"),
                result = json.optString("result"),
                reply = json.optString("reply"),
                engine = json.optString("engine", "fallback")
            )
            "denied" -> ChatOutcome.Denied(json.optString("reply", "تم الرفض."))
            "error" -> ChatOutcome.Reply(json.optString("reply", "حصل خطأ."), json.optString("engine", "fallback"))
            else -> ChatOutcome.Reply(
                json.optString("reply", "رد غير متوقع من الخادم."),
                json.optString("engine", "fallback")
            )
        }
    }
}

/** Parse client keys: public identifiers, not secrets. */
object ParseKeys {
    const val APP_ID = "O0YBvXzWpnHu8IkyTomkoQRtusgGgesKr6nxUjDZ"
    const val REST_KEY = "zUU9XLBzeHH2DAOxN5cr8d3MfWVLk8dwoL97hwOL"
    const val DEFAULT_BASE_URL = "https://parseapi.back4app.com/functions"
}
