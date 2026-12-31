package com.mahmoud.madarmedia

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class MessageRole { USER, AGENT, SYSTEM }

data class ChatMessage(
    val id: Long,
    val role: MessageRole,
    val text: String
)

data class PendingApproval(
    val approvalId: String,
    val approvalToken: String,
    val toolName: String,
    val arguments: String,
    val reason: String
)

data class AgentUiState(
    val messages: List<ChatMessage> = emptyList(),
    val tools: List<McpTool> = emptyList(),
    val pendingApproval: PendingApproval? = null,
    val busy: Boolean = false,
    val lastEngine: String? = null,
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
                    addMessage(MessageRole.SYSTEM, "متصل. ${tools.size} أدوات متاحة.")
                    // One line from the daily review, only when it has something to say.
                    repository.reviewLatest().onSuccess { summary ->
                        if (summary.isNotBlank() && summary != "مفيش جديد") {
                            addMessage(MessageRole.SYSTEM, "آخر مراجعة: $summary")
                        }
                    }
                }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false, connected = false) }
                    addMessage(MessageRole.SYSTEM, "تعذر الاتصال: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    fun sendCommand(command: String) {
        val text = command.trim()
        if (text.isEmpty() || _uiState.value.busy) return
        addMessage(MessageRole.USER, text)
        _uiState.update { it.copy(busy = true) }
        scope.launch {
            repository.chat(text)
                .onSuccess { outcome -> handleOutcome(outcome) }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false) }
                    addMessage(MessageRole.SYSTEM, "فشل الإرسال: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    fun approveTool() {
        val pending = _uiState.value.pendingApproval ?: return
        _uiState.update { it.copy(pendingApproval = null, busy = true) }
        addMessage(MessageRole.SYSTEM, "تمت الموافقة، جاري التنفيذ...")
        scope.launch {
            repository.approve(pending.approvalId, pending.approvalToken)
                .onSuccess { outcome -> handleOutcome(outcome) }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false) }
                    addMessage(MessageRole.SYSTEM, "فشل التنفيذ: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    fun denyTool() {
        val pending = _uiState.value.pendingApproval ?: return
        _uiState.update { it.copy(pendingApproval = null, busy = true) }
        scope.launch {
            repository.deny(pending.approvalId, pending.approvalToken)
                .onSuccess { outcome -> handleOutcome(outcome) }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false) }
                    addMessage(MessageRole.SYSTEM, "فشل الرفض: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    /** The bridge returns "continue" when it hit its per-request model-call cap. */
    private fun continueLoop(depth: Int) {
        if (depth >= 4) {
            _uiState.update { it.copy(busy = false) }
            addMessage(MessageRole.SYSTEM, "وقفت: وصلت لحد الخطوات المسموح في الطلب الواحد.")
            return
        }
        scope.launch {
            repository.chatContinue()
                .onSuccess { handleOutcome(it) }
                .onFailure { error ->
                    _uiState.update { it.copy(busy = false) }
                    addMessage(MessageRole.SYSTEM, "فشل الإكمال: ${error.message ?: "خطأ غير معروف"}")
                }
        }
    }

    fun exportMemory(onReady: (String) -> Unit, onError: (String) -> Unit) {
        scope.launch {
            repository.exportMemory()
                .onSuccess { onReady(it) }
                .onFailure { onError(it.message ?: "خطأ غير معروف") }
        }
    }

    fun endSession() {
        scope.launch { repository.endSession() }
    }

    private fun handleOutcome(outcome: ChatOutcome) {
        when (outcome) {
            is ChatOutcome.Continue -> {
                _uiState.update { it.copy(busy = true) }
                continueLoop(0)
            }
            is ChatOutcome.Reply -> {
                _uiState.update { it.copy(busy = false, lastEngine = outcome.engine.ifBlank { null }) }
                addMessage(MessageRole.AGENT, outcome.text)
            }
            is ChatOutcome.Executed -> {
                _uiState.update { it.copy(busy = false, lastEngine = outcome.engine.ifBlank { null }) }
                if (outcome.reply.isNotBlank() && outcome.reply != outcome.result) {
                    addMessage(MessageRole.AGENT, outcome.reply)
                    addMessage(MessageRole.SYSTEM, "نتيجة ${outcome.toolName}: ${outcome.result}")
                } else {
                    addMessage(MessageRole.AGENT, outcome.result.ifBlank { outcome.reply })
                }
            }
            is ChatOutcome.ApprovalRequired -> {
                _uiState.update {
                    it.copy(
                        busy = false,
                        pendingApproval = PendingApproval(
                            approvalId = outcome.approvalId,
                            approvalToken = outcome.approvalToken,
                            toolName = outcome.toolName,
                            arguments = outcome.arguments,
                            reason = outcome.reason
                        )
                    )
                }
                addMessage(MessageRole.SYSTEM, "الأداة ${outcome.toolName} محتاجة موافقتك قبل التنفيذ.")
            }
            is ChatOutcome.Denied -> {
                _uiState.update { it.copy(busy = false) }
                addMessage(MessageRole.SYSTEM, outcome.text)
            }
        }
    }
}
