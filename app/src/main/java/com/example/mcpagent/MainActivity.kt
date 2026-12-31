package com.example.mcpagent

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val settingsStore = SettingsStore(this)
        var currentSettings = settingsStore.load()

        setContent {
            MaterialTheme {
                var showSettings by remember {
                    mutableStateOf(currentSettings.baseUrl.isBlank() || currentSettings.bearerToken.isBlank())
                }
                var statusMessage by remember { mutableStateOf<String?>(null) }

                var repository by remember {
                    mutableStateOf(
                        AgentRepository(
                            baseUrl = currentSettings.baseUrl.ifBlank { "https://example.com" },
                            bearerToken = currentSettings.bearerToken
                        )
                    )
                }
                var viewModel by remember { mutableStateOf(AgentViewModel(repository)) }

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
                                newRepo.fetchTools()
                                    .onSuccess { tools ->
                                        statusMessage = "تم الاتصال بنجاح (${tools.size} أدوات متاحة)"
                                    }
                                    .onFailure { err ->
                                        statusMessage = "فشل الاتصال: ${err.message}"
                                    }
                            }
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
                                Text("MCP Agent", style = MaterialTheme.typography.titleLarge)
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
