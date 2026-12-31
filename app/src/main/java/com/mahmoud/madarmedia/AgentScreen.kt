package com.mahmoud.madarmedia

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

@Composable
fun AgentScreen(
    messages: List<ChatMessage>,
    tools: List<McpTool>,
    pendingApproval: PendingApproval?,
    busy: Boolean,
    engine: String,
    avatar: MadarAvatar = MadarAvatars[0],
    onSendCommand: (String) -> Unit,
    onApproveTool: () -> Unit,
    onDenyTool: () -> Unit
) {
    var input by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {

        if (tools.isNotEmpty()) {
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(tools) { tool ->
                    AssistChip(
                        onClick = { input = tool.name + " " },
                        label = { Text(tool.name) }
                    )
                }
            }
        }

        if (messages.isEmpty()) {
            Text(
                text = "اكتب أمر بالعربي، مثل: «اعرض الملفات» أو «أضف مهمة في tasks.md: مراجعة التقرير».\n" +
                    "المحرك الحالي: " + if (engine == "gemini") "Gemini" else "الراوتر المحلي (من غير مفتاح Gemini)",
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(24.dp)
            )
        }

        LazyColumn(
            state = listState,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(messages) { message ->
                MessageRow(message, avatar)
            }
        }

        if (busy) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                CircularProgressIndicator(modifier = Modifier.widthIn(max = 18.dp))
                Text("جاري التنفيذ...", style = MaterialTheme.typography.bodySmall)
            }
        }

        if (pendingApproval != null) {
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp)
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        "موافقة مطلوبة: ${pendingApproval.toolName}",
                        style = MaterialTheme.typography.titleSmall
                    )
                    Text(pendingApproval.reason, style = MaterialTheme.typography.bodySmall)
                    Text(
                        "الوسائط: ${pendingApproval.arguments}",
                        style = MaterialTheme.typography.bodySmall
                    )
                    Text(
                        "رقم الموافقة: ${pendingApproval.approvalId}",
                        style = MaterialTheme.typography.bodySmall
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = onApproveTool) { Text("موافقة") }
                        OutlinedButton(onClick = onDenyTool) { Text("رفض") }
                    }
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("اكتب أمر...") },
                maxLines = 4
            )
            Button(
                onClick = {
                    if (input.isNotBlank()) {
                        onSendCommand(input)
                        input = ""
                    }
                },
                enabled = !busy
            ) {
                Text("إرسال")
            }
        }
    }
}

@Composable
private fun MessageRow(message: ChatMessage, avatar: MadarAvatar) {
    val background = when (message.role) {
        MessageRole.USER -> MaterialTheme.colorScheme.primaryContainer
        MessageRole.AGENT -> MaterialTheme.colorScheme.secondaryContainer
        MessageRole.SYSTEM -> MaterialTheme.colorScheme.surfaceVariant
    }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (message.role == MessageRole.USER) Arrangement.End else Arrangement.Start
    ) {
        if (message.role == MessageRole.AGENT) {
            AvatarBadge(avatar = avatar, size = 28.dp)
        }
        Surface(
            color = background,
            shape = RoundedCornerShape(18.dp),
            modifier = Modifier.widthIn(max = 300.dp)
        ) {
            Text(
                text = message.text,
                modifier = Modifier.padding(12.dp),
                style = MaterialTheme.typography.bodyMedium
            )
        }
    }
}
