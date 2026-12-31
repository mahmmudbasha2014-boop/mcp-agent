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
 * Talks to the bridge: /health, /tools, /chat, /chat/approve, /chat/deny.
 * The app never decides that something is approved; the server issues an
 * approval id + one-time token and the app only sends that token back.
 */
class AgentRepository(
    private val baseUrl: String,
    private val bearerToken: String
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun url(path: String): String = baseUrl.trim().trimEnd('/') + path

    private fun request(path: String): Request.Builder =
        Request.Builder()
            .url(url(path))
            .header("Authorization", "Bearer ${bearerToken.trim()}")

    private fun post(path: String, body: JSONObject): Request =
        request(path)
            .post(body.toString().toRequestBody(jsonMedia))
            .header("Content-Type", "application/json")
            .build()

    private fun execute(request: Request): Pair<Int, String> {
        client.newCall(request).execute().use { response ->
            return response.code to (response.body?.string().orEmpty())
        }
    }

    private fun errorMessage(code: Int, body: String): String {
        val detail = runCatching { JSONObject(body).optString("detail") }.getOrNull()
        return if (!detail.isNullOrBlank()) detail else "HTTP $code"
    }

    suspend fun health(): Result<BridgeHealth> = withContext(Dispatchers.IO) {
        runCatching {
            val (code, body) = execute(request("/health").get().build())
            if (code !in 200..299) error(errorMessage(code, body))
            val json = JSONObject(body)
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
            val (code, body) = execute(request("/tools").get().build())
            if (code !in 200..299) error(errorMessage(code, body))
            val arr = JSONObject(body).optJSONArray("tools") ?: JSONArray()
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
            val (code, body) = execute(post("/chat", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            parseOutcome(JSONObject(body))
        }
    }

    suspend fun approve(approvalId: String, approvalToken: String): Result<ChatOutcome> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("approval_id", approvalId)
                .put("approval_token", approvalToken)
            val (code, body) = execute(post("/chat/approve", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            parseOutcome(JSONObject(body))
        }
    }

    suspend fun deny(approvalId: String, approvalToken: String): Result<ChatOutcome> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject()
                .put("approval_id", approvalId)
                .put("approval_token", approvalToken)
            val (code, body) = execute(post("/chat/deny", payload))
            if (code !in 200..299) error(errorMessage(code, body))
            val json = JSONObject(body)
            ChatOutcome.Denied(json.optString("reply", "تم الرفض."))
        }
    }

    private fun parseOutcome(json: JSONObject): ChatOutcome {
        return when (json.optString("status")) {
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
