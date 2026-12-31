package com.example.mcpagent

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONObject

enum class MessageRole { USER, AGENT, SYSTEM }

data class ChatMessage(
    val id: Long,
    val role: MessageRole,
    val text: String
)

data class PendingApproval(
    val toolName: String,
    val argumentsJson: String,
    val command: String
)

data class AgentUiState(
    val messages: List<ChatMessage> = emptyList(),
    val tools: List<McpTool> = emptyList(),
    val pendingApproval: PendingApproval? = null,
    val busy: Boolean = false,
    val connected: Boolean = false
)

class AgentViewModel(private val repository: AgentRepository) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _uiState = MutableStateFlow(AgentUiState())
    val uiState: StateFlow<AgentUiState> = _uiState.asStateFlow()
    private var nextMessageId = 1L

    private fun addMessage(role: MessageRole, text: String) {
        _uiState.update { state ->
            state.copy(messages = state.messages + ChatMessage(nextMessageId++, role, text))
        }
    }

    fun refreshTools() {
        if (_uiState.value.busy) return
        _uiState.update { it.copy(busy = true) }
        scope.launch {
            repository.fetchTools()
                .onSuccess { tools ->
                    _uiState.update { it.copy(tools = tools, busy = false, connected = true) }
                    addMessage(MessageRole.SYSTEM, "متصل. ${tools.size} أداة متاحة.")
                }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false, connected = false) }
                    addMessage(MessageRole.SYSTEM, "تعذر الاتصال: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    fun sendCommand(command: String) {
        val text = command.trim()
        if (text.isEmpty()) return
        addMessage(MessageRole.USER, text)

        val tools = _uiState.value.tools
        if (tools.isEmpty()) {
            addMessage(MessageRole.SYSTEM, "مفيش أدوات محمّلة. اضغط تحديث الأدوات بعد ضبط الإعدادات.")
            return
        }

        val resolved = resolve(tools, text)
        if (resolved == null) {
            addMessage(MessageRole.SYSTEM, hint(tools))
            return
        }

        val (tool, args) = resolved
        _uiState.update { it.copy(pendingApproval = PendingApproval(tool.name, args, text)) }
    }

    fun approveTool() {
        val pending = _uiState.value.pendingApproval ?: return
        _uiState.update { it.copy(pendingApproval = null, busy = true) }
        addMessage(MessageRole.SYSTEM, "تشغيل ${pending.toolName} ...")
        scope.launch {
            repository.callTool(pending.toolName, pending.argumentsJson)
                .onSuccess { output ->
                    _uiState.update { it.copy(busy = false) }
                    addMessage(MessageRole.AGENT, output)
                }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false) }
                    addMessage(MessageRole.SYSTEM, "فشل التنفيذ: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    fun denyTool() {
        val pending = _uiState.value.pendingApproval ?: return
        _uiState.update { it.copy(pendingApproval = null) }
        addMessage(MessageRole.SYSTEM, "تم رفض تشغيل ${pending.toolName}.")
    }

    private fun resolve(tools: List<McpTool>, text: String): Pair<McpTool, String>? {
        val firstToken = text.substringBefore(' ').trim()
        val rest = text.removePrefix(firstToken).trim()

        val named = tools.firstOrNull { it.name.equals(firstToken, ignoreCase = true) }
        if (named != null) return named to argumentsFor(named, rest)

        val genericNames = listOf("chat", "ask", "agent", "run", "query", "prompt", "execute")
        val generic = tools.firstOrNull { it.name.lowercase() in genericNames }
        if (generic != null) return generic to argumentsFor(generic, text)

        if (tools.size == 1) return tools[0] to argumentsFor(tools[0], text)
        return null
    }

    /** Fills the tool's single required string argument with the typed text, or uses the JSON the user typed. */
    private fun argumentsFor(tool: McpTool, value: String): String {
        val trimmed = value.trim()
        if (trimmed.startsWith("{")) return trimmed

        val schema = runCatching { JSONObject(tool.inputSchema) }.getOrNull() ?: return "{}"
        val properties = schema.optJSONObject("properties") ?: return "{}"
        val required = schema.optJSONArray("required")

        val requiredNames = ArrayList<String>()
        if (required != null) {
            for (i in 0 until required.length()) requiredNames.add(required.optString(i))
        }

        val stringKeys = ArrayList<String>()
        val keys = properties.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val prop = properties.optJSONObject(key)
            val type = prop?.optString("type").orEmpty()
            if (type == "string" || type.isEmpty()) stringKeys.add(key)
        }

        val target = when {
            requiredNames.size == 1 && stringKeys.contains(requiredNames[0]) -> requiredNames[0]
            stringKeys.size == 1 -> stringKeys[0]
            else -> return "{}"
        }
        return JSONObject().put(target, trimmed).toString()
    }

    private fun hint(tools: List<McpTool>): String {
        val names = tools.joinToString("، ") { it.name }
        val example = tools.first().name
        return "مش قادر أحدد الأداة. اكتب اسم الأداة وبعدها الوسائط JSON، مثل: $example {\"query\":\"...\"}. الأدوات المتاحة: $names"
    }
}
