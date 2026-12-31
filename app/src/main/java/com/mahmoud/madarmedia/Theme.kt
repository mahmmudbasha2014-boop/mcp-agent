package com.mahmoud.madarmedia

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color

private val Ink = Color(0xFF0B1020)
private val InkSoft = Color(0xFF141A2E)
private val Mint = Color(0xFF3DDC97)
private val Violet = Color(0xFF7C6CF7)
private val Sand = Color(0xFFF2E9D8)

val MadarColors = darkColorScheme(
    primary = Mint,
    onPrimary = Color(0xFF06251A),
    secondary = Violet,
    onSecondary = Color.White,
    background = Ink,
    onBackground = Sand,
    surface = InkSoft,
    onSurface = Sand,
    surfaceVariant = Color(0xFF1E2540),
    onSurfaceVariant = Color(0xFFB9C0D4),
    error = Color(0xFFFF6B6B)
)

@Composable
fun MadarTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = MadarColors, content = content)
}

/** One shared gradient behind every screen, so the app reads as one piece. */
@Composable
fun MadarBackground(content: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.linearGradient(
                    colors = listOf(Ink, Color(0xFF121A33), InkSoft),
                    start = Offset(0f, 0f),
                    end = Offset(900f, 1600f)
                )
            )
    ) { content() }
}
