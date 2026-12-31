package com.example.mcpagent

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
    val inputSchema: String
)

/**
 * Minimal MCP client over the streamable HTTP transport:
 * JSON-RPC 2.0 POSTs, optional bearer auth, Mcp-Session-Id handling and
 * plain JSON or text/event-stream responses.
 */
class AgentRepository(
    private val baseUrl: String,
    private val bearerToken: String
) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private var sessionId: String? = null
    private var requestId = 0
    private var initialized = false

    /** Uses the URL as given when it already has a path, otherwise appends /mcp. */
    private fun endpoint(): String {
        val base = baseUrl.trim().trimEnd('/')
        val afterScheme = base.substringAfter("://", "")
        val path = afterScheme.substringAfter('/', "")
        return if (path.isNotEmpty()) base else "$base/mcp"
    }

    private fun nextId(): Int {
        requestId += 1
        return requestId
    }

    private fun postJson(payload: String): Pair<String, String> {
        val request = Request.Builder()
            .url(endpoint())
            .post(payload.toRequestBody(jsonMedia))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .apply {
                if (bearerToken.isNotBlank()) {
                    header("Authorization", "Bearer ${bearerToken.trim()}")
                }
                sessionId?.let { header("Mcp-Session-Id", it) }
            }
            .build()

        client.newCall(request).execute().use { response ->
            val newSession = response.header("Mcp-Session-Id")
            if (!newSession.isNullOrBlank()) sessionId = newSession
            val body = response.body?.string().orEmpty()
            if (!response.isSuccessful && body.isBlank()) {
                throw IllegalStateException("HTTP ${response.code} ${response.message}")
            }
            return (response.header("Content-Type") ?: "") to body
        }
    }

    private fun extractResponse(contentType: String, body: String, id: Int): JSONObject {
        if (contentType.contains("text/event-stream")) {
            for (line in body.lineSequence()) {
                val trimmed = line.trim()
                if (!trimmed.startsWith("data:")) continue
                val payload = trimmed.removePrefix("data:").trim()
                if (!payload.startsWith("{")) continue
                val obj = runCatching { JSONObject(payload) }.getOrNull() ?: continue
                if (obj.optInt("id", -1) == id) return obj
            }
            throw IllegalStateException("لم يصل رد من الخادم")
        }
        val text = body.trim()
        if (text.isEmpty()) throw IllegalStateException("رد فارغ من الخادم")
        return JSONObject(text)
    }

    private fun rpc(method: String, params: JSONObject): JSONObject {
        val id = nextId()
        val payload = JSONObject()
            .put("jsonrpc", "2.0")
            .put("id", id)
            .put("method", method)
            .put("params", params)

        val (contentType, body) = postJson(payload.toString())
        val response = extractResponse(contentType, body, id)

        val error = response.optJSONObject("error")
        if (error != null) {
            throw IllegalStateException(error.optString("message", "خطأ من الخادم"))
        }
        return response.optJSONObject("result") ?: JSONObject()
    }

    private fun notify(method: String, params: JSONObject) {
        val payload = JSONObject()
            .put("jsonrpc", "2.0")
            .put("method", method)
            .put("params", params)
        runCatching { postJson(payload.toString()) }
    }

    private fun ensureInitialized() {
        if (initialized) return
        val params = JSONObject()
            .put("protocolVersion", "2024-11-05")
            .put("capabilities", JSONObject())
            .put("clientInfo", JSONObject().put("name", "mcp-agent-android").put("version", "1.0"))
        rpc("initialize", params)
        notify("notifications/initialized", JSONObject())
        initialized = true
    }

    suspend fun fetchTools(): Result<List<McpTool>> = withContext(Dispatchers.IO) {
        runCatching {
            ensureInitialized()
            val result = rpc("tools/list", JSONObject())
            val tools = result.optJSONArray("tools") ?: JSONArray()
            val out = ArrayList<McpTool>()
            for (i in 0 until tools.length()) {
                val item = tools.optJSONObject(i) ?: continue
                out.add(
                    McpTool(
                        name = item.optString("name"),
                        description = item.optString("description"),
                        inputSchema = item.optJSONObject("inputSchema")?.toString() ?: "{}"
                    )
                )
            }
            out
        }
    }

    suspend fun callTool(name: String, argumentsJson: String): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            ensureInitialized()
            val args = if (argumentsJson.isBlank()) JSONObject() else JSONObject(argumentsJson)
            val params = JSONObject().put("name", name).put("arguments", args)
            val result = rpc("tools/call", params)
            val text = readContent(result)
            if (result.optBoolean("isError", false)) {
                throw IllegalStateException(if (text.isBlank()) "أعادت الأداة خطأ" else text)
            }
            if (text.isBlank()) result.toString() else text
        }
    }

    private fun readContent(result: JSONObject): String {
        val content = result.optJSONArray("content") ?: return ""
        val parts = ArrayList<String>()
        for (i in 0 until content.length()) {
            val block = content.optJSONObject(i) ?: continue
            if (block.optString("type") == "text") {
                parts.add(block.optString("text"))
            } else {
                parts.add(block.toString())
            }
        }
        return parts.joinToString("\n")
    }
}
