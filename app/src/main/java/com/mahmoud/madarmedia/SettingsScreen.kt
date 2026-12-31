package com.mahmoud.madarmedia

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
fun SettingsScreen(
    initialSettings: BridgeSettings,
    statusMessage: String?,
    onSaveAndTest: (String, String) -> Unit,
    onExportMemory: () -> Unit,
    avatarId: String,
    onPickAvatar: (String) -> Unit,
    onBack: () -> Unit
) {
    var baseUrl by remember { mutableStateOf(initialSettings.baseUrl) }
    var token by remember { mutableStateOf(initialSettings.bearerToken) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .systemBarsPadding()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("إعدادات الاتصال", style = MaterialTheme.typography.titleLarge)

        Text("شكل المساعد", style = MaterialTheme.typography.titleMedium)
        // Two rows of three so all six stay inside the screen on a 320dp phone.
        MadarAvatars.chunked(3).forEach { row ->
            androidx.compose.foundation.layout.Row(
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth()
            ) {
                row.forEach { avatar ->
                    androidx.compose.foundation.layout.Column(
                        horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally
                    ) {
                        AvatarBadge(
                            avatar = avatar,
                            size = 56.dp,
                            selected = avatar.id == avatarId,
                            onClick = { onPickAvatar(avatar.id) }
                        )
                        Text(avatar.name, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        }

        OutlinedTextField(
            value = baseUrl,
            onValueChange = { baseUrl = it },
            label = { Text("عنوان الجسر (Base URL)") },
            placeholder = { Text("https://example.com") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )

        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            label = { Text("رمز الاتصال (Bearer Token)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )

        Text(
            "التوكن بيتبعت للجسر في كل طلب. مفتاح Gemini (لو موجود) بيتحط على الخادم مش هنا.",
            style = MaterialTheme.typography.bodySmall
        )

        if (statusMessage != null) {
            Text(statusMessage, style = MaterialTheme.typography.bodyMedium)
        }

        Button(
            onClick = { onSaveAndTest(baseUrl, token) },
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("حفظ واختبار الاتصال")
        }

        Button(
            onClick = onExportMemory,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("نزّل ذاكرة المساعد (JSON)")
        }

        TextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) {
            Text("رجوع")
        }
    }
}
