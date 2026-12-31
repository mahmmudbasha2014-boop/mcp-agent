package com.mahmoud.madarmedia

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Avatars are drawn in code (no image assets, no licensing, no downloads).
 * Each one is a face made of a few primitives so it stays readable at 28dp.
 */
data class MadarAvatar(val id: String, val name: String, val ring: Color, val face: Color, val accent: Color)

val MadarAvatars = listOf(
    MadarAvatar("orbit", "مدار", Color(0xFF3DDC97), Color(0xFF0E2233), Color(0xFF3DDC97)),
    MadarAvatar("noor", "نور", Color(0xFFFFC46B), Color(0xFF2A1B10), Color(0xFFFFC46B)),
    MadarAvatar("sada", "صدى", Color(0xFF7C6CF7), Color(0xFF1A1233), Color(0xFFB6ACFF)),
    MadarAvatar("nakhla", "نخلة", Color(0xFF4FD1C5), Color(0xFF0C2626), Color(0xFF4FD1C5)),
    MadarAvatar("nagm", "نجم", Color(0xFFFF8FA3), Color(0xFF2A1018), Color(0xFFFF8FA3)),
    MadarAvatar("rakia", "راكيا", Color(0xFF9AE6B4), Color(0xFF102A1B), Color(0xFF9AE6B4))
)

fun avatarById(id: String?): MadarAvatar = MadarAvatars.firstOrNull { it.id == id } ?: MadarAvatars[0]

@Composable
fun AvatarBadge(
    avatar: MadarAvatar,
    size: Dp = 36.dp,
    selected: Boolean = false,
    onClick: (() -> Unit)? = null
) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .border(width = if (selected) 3.dp else 1.dp, color = avatar.ring.copy(alpha = if (selected) 1f else 0.45f), shape = CircleShape)
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
    ) {
        Canvas(modifier = Modifier.size(size)) { drawAvatar(avatar) }
    }
}

private fun DrawScope.drawAvatar(avatar: MadarAvatar) {
    val w = size.width
    val h = size.height
    drawRect(
        brush = Brush.linearGradient(
            colors = listOf(avatar.face, avatar.ring.copy(alpha = 0.35f)),
            start = Offset(0f, 0f),
            end = Offset(w, h)
        )
    )
    // head
    drawCircle(color = avatar.ring.copy(alpha = 0.22f), radius = w * 0.30f, center = Offset(w * 0.5f, h * 0.40f))
    drawCircle(color = avatar.ring, radius = w * 0.30f, center = Offset(w * 0.5f, h * 0.40f), style = androidx.compose.ui.graphics.drawscope.Stroke(width = w * 0.045f))
    // eyes
    drawCircle(color = avatar.accent, radius = w * 0.045f, center = Offset(w * 0.40f, h * 0.37f))
    drawCircle(color = avatar.accent, radius = w * 0.045f, center = Offset(w * 0.60f, h * 0.37f))
    // smile arc
    val smile = Path().apply {
        moveTo(w * 0.38f, h * 0.48f)
        quadraticBezierTo(w * 0.5f, h * 0.58f, w * 0.62f, h * 0.48f)
    }
    drawPath(smile, color = avatar.accent, style = androidx.compose.ui.graphics.drawscope.Stroke(width = w * 0.05f))
    // shoulders
    drawArc(
        color = avatar.ring.copy(alpha = 0.55f),
        startAngle = 200f,
        sweepAngle = 140f,
        useCenter = false,
        topLeft = Offset(w * 0.18f, h * 0.58f),
        size = Size(w * 0.64f, h * 0.55f),
        style = androidx.compose.ui.graphics.drawscope.Stroke(width = w * 0.06f)
    )
}
