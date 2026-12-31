package com.mahmoud.madarmedia

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private var activeViewModel: AgentViewModel? = null

    override fun onStop() {
        super.onStop()
        // Session end: the bridge turns this conversation into memory lines.
        activeViewModel?.endSession()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val settingsStore = SettingsStore(this)

        // Debug builds can be pre-filled from adb (used by the CI smoke test).
        if (BuildConfig.DEBUG) {
            val base = intent.getStringExtra("base_url")
            val token = intent.getStringExtra("bridge_token")
            if (!base.isNullOrBlank() && !token.isNullOrBlank()) {
                settingsStore.save(base, token)
            }
        }
        val autoMessage = if (BuildConfig.DEBUG) intent.getStringExtra("auto_message") else null

        var currentSettings = settingsStore.load()

        setContent {
            MadarTheme {
                var showSettings by remember {
                    mutableStateOf(currentSettings.baseUrl.isBlank() || currentSettings.bearerToken.isBlank())
                }
                var statusMessage by remember { mutableStateOf<String?>(null) }
                var avatarId by remember { mutableStateOf(settingsStore.loadAvatar()) }

                var repository by remember {
                    mutableStateOf(
                        AgentRepository(
                            baseUrl = currentSettings.baseUrl.ifBlank { ParseKeys.DEFAULT_BASE_URL },
                            bearerToken = currentSettings.bearerToken
                        )
                    )
                }
                var viewModel by remember { mutableStateOf(AgentViewModel(repository)) }

                LaunchedEffect(viewModel) { activeViewModel = viewModel }

                var pendingExport by remember { mutableStateOf<String?>(null) }
                val exportLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.CreateDocument("application/json")
                ) { uri ->
                    val json = pendingExport
                    if (uri != null && json != null) {
                        runCatching {
                            contentResolver.openOutputStream(uri)?.use { it.write(json.toByteArray()) }
                        }.onSuccess { statusMessage = "اتنزلت ذاكرة المساعد." }
                            .onFailure { statusMessage = "فشل الحفظ: ${it.message}" }
                    }
                    pendingExport = null
                }

                if (autoMessage != null) {
                    LaunchedEffect(autoMessage) {
                        viewModel.sendCommand(autoMessage)
                        viewModel.refreshTools()
                    }
                }

                if (showSettings) {
                    SettingsScreen(
                        initialSettings = currentSettings,
                        statusMessage = statusMessage,
                        onSaveAndTest = { baseUrl, token ->
                            settingsStore.save(baseUrl, token)
                            currentSettings = BridgeSettings(baseUrl.trim(), token.trim())
                            val newRepo = AgentRepository(currentSettings.baseUrl, currentSettings.bearerToken)
                            repository = newRepo
                            viewModel = AgentViewModel(newRepo)

                            lifecycleScope.launch {
                                statusMessage = "جاري اختبار الاتصال..."
                                newRepo.health()
                                    .onSuccess { health ->
                                        statusMessage = "متصل بالجسر (نسخة ${health.version}) — محرك: " +
                                            if (health.engine == "gemini") "Gemini" else "الراوتر المحلي"
                                    }
                                    .onFailure { err ->
                                        statusMessage = "فشل الاتصال: ${err.message}"
                                    }
                            }
                        },
                        avatarId = avatarId,
                        onPickAvatar = { picked ->
                            avatarId = picked
                            settingsStore.saveAvatar(picked)
                        },
                        onExportMemory = {
                            viewModel.exportMemory(
                                onReady = { json ->
                                    pendingExport = json
                                    exportLauncher.launch("madar-memory.json")
                                },
                                onError = { statusMessage = "فشل التصدير: $it" }
                            )
                        },
                        onBack = { showSettings = false }
                    )
                } else {
                    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

                    Scaffold(
                        topBar = {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    AvatarBadge(avatar = avatarById(avatarId), size = 56.dp)
                                    Column {
                                        Text("Madar Media", style = MaterialTheme.typography.titleLarge)
                                        // Only ever shows an engine the server actually named in a reply.
                                        Text(
                                            when (uiState.lastEngine) {
                                                null -> "لسه متصلش"
                                                "gemini" -> "Gemini"
                                                else -> "الراوتر المحلي"
                                            },
                                            style = MaterialTheme.typography.labelSmall
                                        )
                                    }
                                }
                                TextButton(onClick = {
                                    statusMessage = null
                                    showSettings = true
                                }) {
                                    Text("الإعدادات")
                                }
                            }
                        }
                    ) { innerPadding ->
                        Box(modifier = Modifier.padding(innerPadding)) {
                            AgentScreen(
                                messages = uiState.messages,
                                tools = uiState.tools,
                                pendingApproval = uiState.pendingApproval,
                                busy = uiState.busy,
                                avatar = avatarById(avatarId),
                                onSendCommand = viewModel::sendCommand,
                                onApproveTool = viewModel::approveTool,
                                onDenyTool = viewModel::denyTool
                            )
                        }
                    }
                }
            }
        }
    }
}
