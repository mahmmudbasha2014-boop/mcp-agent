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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Faces drawn in code: two eyes, brows, a mouth and a mood. No image assets,
 * no downloads, no licensing. Every face keeps its features big enough to read
 * at 28dp.
 */
enum class Mood { CALM, HAPPY, SERIOUS, BUSY, WISE, BRIGHT }

data class MadarAvatar(
    val id: String,
    val name: String,
    val mood: Mood,
    val skin: Color,
    val hair: Color,
    val ring: Color,
    val accessory: Accessory = Accessory.NONE
)

enum class Accessory { NONE, GLASSES, HEADBAND, CAP }

val MadarAvatars = listOf(
    MadarAvatar("hadi", "هادي", Mood.CALM, Color(0xFFF2C9A0), Color(0xFF2B2F4A), Color(0xFF3DDC97)),
    MadarAvatar("marah", "مرح", Mood.HAPPY, Color(0xFFE8B48A), Color(0xFF3A2A1E), Color(0xFFFFC46B)),
    MadarAvatar("gad", "جدّي", Mood.SERIOUS, Color(0xFFD9A277), Color(0xFF1F2436), Color(0xFF7C6CF7), Accessory.GLASSES),
    MadarAvatar("mashghul", "مشغول", Mood.BUSY, Color(0xFFF0C6A8), Color(0xFF2F2338), Color(0xFFFF8FA3), Accessory.HEADBAND),
    MadarAvatar("hakim", "حكيم", Mood.WISE, Color(0xFFE3B98F), Color(0xFF4A4A4A), Color(0xFF9AE6B4)),
    MadarAvatar("nour", "نور", Mood.BRIGHT, Color(0xFFF7D3B0), Color(0xFF5A3B1E), Color(0xFF4FD1C5), Accessory.CAP)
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
            .border(
                width = if (selected) 3.dp else 1.dp,
                color = avatar.ring.copy(alpha = if (selected) 1f else 0.5f),
                shape = CircleShape
            )
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
    ) {
        Canvas(modifier = Modifier.size(size)) { drawFace(avatar) }
    }
}

private fun DrawScope.drawFace(avatar: MadarAvatar) {
    val w = size.width
    val h = size.height
    val ink = Color(0xFF161A28)

    // backdrop: soft vignette so the face reads as an object, not a sticker
    drawCircle(
        brush = androidx.compose.ui.graphics.Brush.radialGradient(
            colors = listOf(avatar.ring.copy(alpha = 0.35f), Color(0x00000000)),
            center = Offset(w * 0.38f, h * 0.30f),
            radius = w * 0.85f
        ),
        radius = w * 0.5f,
        center = Offset(w / 2, h / 2)
    )

    val headR = w * 0.34f
    val headC = Offset(w * 0.5f, h * 0.46f)

    // contact shadow under the chin (depth cue)
    drawOval(
        brush = androidx.compose.ui.graphics.Brush.radialGradient(
            colors = listOf(Color(0x66000000), Color(0x00000000)),
            center = Offset(headC.x, headC.y + headR * 0.95f),
            radius = headR * 1.1f
        ),
        topLeft = Offset(headC.x - headR * 0.95f, headC.y + headR * 0.55f),
        size = Size(headR * 1.9f, headR * 0.85f)
    )

    // head: lit from the upper left, shaded to the lower right
    drawCircle(
        brush = androidx.compose.ui.graphics.Brush.radialGradient(
            colors = listOf(
                lighten(avatar.skin, 0.22f),
                avatar.skin,
                darken(avatar.skin, 0.30f)
            ),
            center = Offset(headC.x - headR * 0.45f, headC.y - headR * 0.50f),
            radius = headR * 2.0f
        ),
        radius = headR,
        center = headC
    )
    // rim light on the opposite edge
    drawArc(
        color = Color(0x55FFFFFF),
        startAngle = 20f,
        sweepAngle = 70f,
        useCenter = false,
        topLeft = Offset(headC.x - headR, headC.y - headR),
        size = Size(headR * 2f, headR * 2f),
        style = Stroke(width = w * 0.03f)
    )

    // hair
    val hairPath = Path().apply {
        addArc(
            oval = androidx.compose.ui.geometry.Rect(
                left = headC.x - headR,
                top = headC.y - headR,
                right = headC.x + headR,
                bottom = headC.y + headR * 0.55f
            ),
            startAngleDegrees = 190f,
            sweepAngleDegrees = 160f
        )
    }
    drawPath(
        hairPath,
        brush = androidx.compose.ui.graphics.Brush.linearGradient(
            colors = listOf(lighten(avatar.hair, 0.18f), avatar.hair, darken(avatar.hair, 0.25f)),
            start = Offset(headC.x - headR, headC.y - headR),
            end = Offset(headC.x + headR, headC.y)
        )
    )

    // eyes
    val eyeY = headC.y - headR * 0.10f
    val eyeDx = headR * 0.42f
    val eyeR = headR * 0.13f
    when (avatar.mood) {
        Mood.CALM, Mood.WISE -> {
            // soft closed eyes
            listOf(headC.x - eyeDx, headC.x + eyeDx).forEach { x ->
                val p = Path().apply {
                    moveTo(x - eyeR * 1.3f, eyeY)
                    quadraticBezierTo(x, eyeY + eyeR, x + eyeR * 1.3f, eyeY)
                }
                drawPath(p, color = ink, style = Stroke(width = w * 0.045f))
            }
        }
        Mood.BUSY -> {
            drawCircle(color = Color.White, radius = eyeR * 1.25f, center = Offset(headC.x - eyeDx, eyeY))
            drawCircle(color = ink, radius = eyeR * 0.7f, center = Offset(headC.x - eyeDx + eyeR * 0.25f, eyeY))
            val p = Path().apply {
                moveTo(headC.x + eyeDx - eyeR * 1.3f, eyeY)
                quadraticBezierTo(headC.x + eyeDx, eyeY + eyeR, headC.x + eyeDx + eyeR * 1.3f, eyeY)
            }
            drawPath(p, color = ink, style = Stroke(width = w * 0.045f))
        }
        else -> {
            listOf(headC.x - eyeDx, headC.x + eyeDx).forEach { x ->
                drawCircle(color = Color.White, radius = eyeR * 1.25f, center = Offset(x, eyeY))
                drawCircle(color = ink, radius = eyeR * 0.7f, center = Offset(x, eyeY))
            }
        }
    }

    // brows carry most of the mood
    val browY = eyeY - headR * 0.34f
    fun brow(x: Float, tilt: Float) {
        val p = Path().apply {
            moveTo(x - eyeR * 1.4f, browY + tilt)
            lineTo(x + eyeR * 1.4f, browY - tilt)
        }
        drawPath(p, color = avatar.hair, style = Stroke(width = w * 0.05f))
    }
    when (avatar.mood) {
        Mood.SERIOUS -> { brow(headC.x - eyeDx, headR * 0.08f); brow(headC.x + eyeDx, -headR * 0.08f) }
        Mood.BUSY -> { brow(headC.x - eyeDx, 0f); brow(headC.x + eyeDx, -headR * 0.14f) }
        Mood.HAPPY, Mood.BRIGHT -> { brow(headC.x - eyeDx, -headR * 0.06f); brow(headC.x + eyeDx, headR * 0.06f) }
        else -> { brow(headC.x - eyeDx, 0f); brow(headC.x + eyeDx, 0f) }
    }

    // mouth
    val mouthY = headC.y + headR * 0.42f
    val mouthW = headR * 0.55f
    when (avatar.mood) {
        Mood.HAPPY, Mood.BRIGHT -> {
            val p = Path().apply {
                moveTo(headC.x - mouthW, mouthY - headR * 0.05f)
                quadraticBezierTo(headC.x, mouthY + headR * 0.30f, headC.x + mouthW, mouthY - headR * 0.05f)
                close()
            }
            drawPath(p, color = Color(0xFF8C3B3B))
        }
        Mood.SERIOUS -> {
            drawLine(ink, Offset(headC.x - mouthW, mouthY), Offset(headC.x + mouthW, mouthY), strokeWidth = w * 0.05f)
        }
        Mood.BUSY -> {
            drawCircle(color = Color(0xFF8C3B3B), radius = headR * 0.10f, center = Offset(headC.x, mouthY))
        }
        else -> {
            val p = Path().apply {
                moveTo(headC.x - mouthW, mouthY)
                quadraticBezierTo(headC.x, mouthY + headR * 0.18f, headC.x + mouthW, mouthY)
            }
            drawPath(p, color = ink, style = Stroke(width = w * 0.05f))
        }
    }

    // cheek highlight + nose: the two small cues that make it read as 3D
    drawOval(
        brush = androidx.compose.ui.graphics.Brush.radialGradient(
            colors = listOf(Color(0x88FFFFFF), Color(0x00FFFFFF)),
            center = Offset(headC.x - headR * 0.52f, headC.y + headR * 0.18f),
            radius = headR * 0.34f
        ),
        topLeft = Offset(headC.x - headR * 0.78f, headC.y - headR * 0.02f),
        size = Size(headR * 0.55f, headR * 0.42f)
    )
    drawOval(
        brush = androidx.compose.ui.graphics.Brush.linearGradient(
            colors = listOf(darken(avatar.skin, 0.12f), lighten(avatar.skin, 0.10f))
        ),
        topLeft = Offset(headC.x - headR * 0.07f, headC.y + headR * 0.02f),
        size = Size(headR * 0.16f, headR * 0.30f)
    )

    // accessory
    when (avatar.accessory) {
        Accessory.GLASSES -> {
            val r = eyeR * 1.6f
            listOf(headC.x - eyeDx, headC.x + eyeDx).forEach { x ->
                drawCircle(color = avatar.hair.copy(alpha = 0.85f), radius = r, center = Offset(x, eyeY), style = Stroke(width = w * 0.035f))
            }
            drawLine(avatar.hair.copy(alpha = 0.85f), Offset(headC.x - eyeDx + r, eyeY), Offset(headC.x + eyeDx - r, eyeY), strokeWidth = w * 0.03f)
        }
        Accessory.HEADBAND -> {
            drawRect(
                color = avatar.ring,
                topLeft = Offset(headC.x - headR, headC.y - headR * 0.62f),
                size = Size(headR * 2f, headR * 0.22f)
            )
        }
        Accessory.CAP -> {
            drawArc(
                color = avatar.ring,
                startAngle = 180f,
                sweepAngle = 180f,
                useCenter = true,
                topLeft = Offset(headC.x - headR * 1.05f, headC.y - headR * 1.15f),
                size = Size(headR * 2.1f, headR * 1.5f)
            )
        }
        Accessory.NONE -> Unit
    }
}


private fun lighten(color: Color, amount: Float): Color = Color(
    red = (color.red + (1f - color.red) * amount).coerceIn(0f, 1f),
    green = (color.green + (1f - color.green) * amount).coerceIn(0f, 1f),
    blue = (color.blue + (1f - color.blue) * amount).coerceIn(0f, 1f),
    alpha = color.alpha
)

private fun darken(color: Color, amount: Float): Color = Color(
    red = (color.red * (1f - amount)).coerceIn(0f, 1f),
    green = (color.green * (1f - amount)).coerceIn(0f, 1f),
    blue = (color.blue * (1f - amount)).coerceIn(0f, 1f),
    alpha = color.alpha
)
