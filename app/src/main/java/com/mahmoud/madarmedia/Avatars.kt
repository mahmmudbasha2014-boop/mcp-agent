package com.mahmoud.madarmedia

import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Six rendered 3D heads, shipped as PNG assets (512x512, transparent).
 * They were rendered offline with a real light setup (key / fill / rim), so the
 * depth is baked in: nothing is drawn at runtime and the app needs no network.
 */
data class MadarAvatar(
    val id: String,
    val name: String,
    val ring: Color,
    val resId: Int
)

val MadarAvatars = listOf(
    MadarAvatar("hadi", "هادي", Color(0xFF3DDC97), R.drawable.avatar_hadi),
    MadarAvatar("marah", "مرح", Color(0xFFFFC46B), R.drawable.avatar_marah),
    MadarAvatar("gad", "جدّي", Color(0xFF7C6CF7), R.drawable.avatar_gad),
    MadarAvatar("mashghul", "مشغول", Color(0xFFFF8FA3), R.drawable.avatar_mashghul),
    MadarAvatar("hakim", "حكيم", Color(0xFF9AE6B4), R.drawable.avatar_hakim),
    MadarAvatar("nour", "نور", Color(0xFF4FD1C5), R.drawable.avatar_nour)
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
                color = avatar.ring.copy(alpha = if (selected) 1f else 0.45f),
                shape = CircleShape
            )
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
    ) {
        Image(
            painter = painterResource(avatar.resId),
            contentDescription = avatar.name,
            contentScale = ContentScale.Crop,
            modifier = Modifier.size(size)
        )
    }
}
