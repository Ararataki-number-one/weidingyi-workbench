package dev.weidingyi.workbench

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*

enum class ThemeMode(val title: String) {
    system("跟随系统"),
    defaultLight("原装极简浅色"),
    obsidianDark("曜石深色"),
    warmStudio("暖砂创作者"),
}

class Palette(vararg hex: Long) {
    private val colors = hex.map { Color(it) }
    val canvas = colors[0]
    val sidebar = colors[1]
    val card = colors[2]
    val raised = colors[3]
    val ink = colors[4]
    val sub = colors[5]
    val line = colors[6]
    val accent = colors[7]
    val good = colors[8]
    val bad = colors[9]
    val warn = colors[10]
}

val light =
    Palette(
        0xFFF5F5F7,
        0xFFFAFAFC,
        0xFFFFFFFF,
        0xFFF5F5F7,
        0xFF1D1D1F,
        0xFF6E6E73,
        0x14000000,
        0xFF0071E3,
        0xFF188444,
        0xFFD70015,
        0xFFD97706,
    )
val dark =
    Palette(
        0xFF0B0F17,
        0xFF0D121C,
        0xFF141C2B,
        0xFF1A2436,
        0xFFE6EEF8,
        0xFF94A3B8,
        0x2994A3B8,
        0xFF2997FF,
        0xFF30D158,
        0xFFFF453A,
        0xFFF59E0B,
    )
val warm =
    Palette(
        0xFFF6EFE2,
        0xFFECE2D0,
        0xFFFBF7EF,
        0xFFEFE6D5,
        0xFF2F2418,
        0xFF6B5842,
        0x29785C36,
        0xFF9A5B13,
        0xFF3C7D44,
        0xFFC92A2A,
        0xFFB45309,
    )
val colors = staticCompositionLocalOf { light }
val p: Palette
    @Composable get() = colors.current

@Composable
fun palette(mode: ThemeMode) =
    when (mode) {
        ThemeMode.system -> if (isSystemInDarkTheme()) dark else light
        ThemeMode.obsidianDark -> dark
        ThemeMode.warmStudio -> warm
        else -> light
    }

@Composable
fun Theme(mode: ThemeMode, content: @Composable () -> Unit) {
    val x = palette(mode)
    val base = if (x === dark) darkColorScheme() else lightColorScheme()
    CompositionLocalProvider(colors provides x, LocalContentColor provides x.ink) {
        MaterialTheme(
            colorScheme =
                base.copy(
                    primary = x.accent,
                    onPrimary = if (x === dark) x.canvas else Color.White,
                    surface = x.card,
                    onSurface = x.ink,
                    background = x.canvas,
                    onBackground = x.ink,
                    surfaceVariant = x.raised,
                    onSurfaceVariant = x.sub,
                    outline = x.sub,
                    outlineVariant = x.line,
                    surfaceContainerHigh = x.card,
                    error = x.bad,
                ),
            content = content,
        )
    }
}

@Composable
fun Page(block: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
        content = block,
    )
}

@Composable
fun Bento(
    mod: Modifier = Modifier,
    click: (() -> Unit)? = null,
    block: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        mod.fillMaxWidth(),
        shape = RoundedCornerShape(22.dp),
        border = BorderStroke(0.75.dp, p.line),
        color = p.card,
    ) {
        Column(
            (if (click != null) Modifier.clickable(onClick = click) else Modifier).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            content = block,
        )
    }
}

@Composable fun Heading(value: String) = Text(value, fontWeight = FontWeight.Bold, fontSize = 21.sp)

@Composable fun Hint(value: String) = Text(value, color = p.sub, fontSize = 13.sp)

@Composable
fun Strip(block: @Composable RowScope.() -> Unit) =
    Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = block,
    )

@Composable
fun Segments(labels: List<String>, index: Int, select: (Int) -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(p.raised, CircleShape).padding(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        labels.forEachIndexed { i, label ->
            Box(
                Modifier.weight(1f)
                    .background(if (index == i) p.card else Color.Transparent, CircleShape)
                    .clickable { select(i) }
                    .padding(vertical = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = if (index == i) p.accent else p.sub,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
            }
        }
    }
}

@Composable
fun Field(
    label: String,
    value: String,
    secret: Boolean = false,
    multi: Boolean = false,
    change: (String) -> Unit,
) {
    OutlinedTextField(
        value,
        change,
        Modifier.fillMaxWidth(),
        label = { Text(label) },
        shape = RoundedCornerShape(16.dp),
        singleLine = !multi,
        maxLines = if (multi) 5 else 1,
        visualTransformation =
            if (secret) PasswordVisualTransformation() else VisualTransformation.None,
    )
}

@Composable
fun Bar(fraction: Float, tint: Color) {
    Box(Modifier.fillMaxWidth().height(5.dp).background(p.raised, CircleShape)) {
        Box(
            Modifier.fillMaxHeight()
                .fillMaxWidth(fraction.coerceIn(0f, 1f))
                .background(tint, CircleShape)
        )
    }
}

@Composable
fun RowScope.MetricTile(
    title: String,
    icon: ImageVector,
    value: String,
    progress: Float,
    caption: String,
    tint: Color,
) {
    Bento(Modifier.weight(1f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Hint(title)
            Spacer(Modifier.weight(1f))
            Icon(icon, null, Modifier.size(18.dp), tint)
        }
        Text(
            value,
            style =
                TextStyle(
                    fontSize = 32.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace,
                    fontFeatureSettings = "tnum",
                ),
            maxLines = 1,
        )
        Bar(progress, tint)
        Hint(caption)
    }
}

@Composable
fun StatusPill(label: String, online: Boolean) {
    val alpha by
        rememberInfiniteTransition(label = "online")
            .animateFloat(
                0.35f,
                1f,
                infiniteRepeatable(tween(950), RepeatMode.Reverse),
                label = "pulse",
            )
    val tint = if (online) p.good else p.warn
    Row(
        Modifier.background(tint.copy(alpha = .11f), CircleShape).padding(10.dp, 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(6.dp).background(tint.copy(alpha = alpha), CircleShape))
        Spacer(Modifier.width(6.dp))
        Text(label, color = tint, fontSize = 12.sp)
    }
}

val tabs = listOf("总览", "AI 对话", "远程控屏", "桌面互通", "设置")

@Composable
fun CompactDock(tab: Int, select: (Int) -> Unit) {
    val icons =
        listOf(
            Icons.Default.Home,
            Icons.Default.Email,
            Icons.Default.PlayArrow,
            Icons.AutoMirrored.Filled.List,
            Icons.Default.Settings,
        )
    Surface(
        Modifier.padding(12.dp, 8.dp),
        color = p.sidebar,
        shape = CircleShape,
        shadowElevation = 6.dp,
        border = BorderStroke(.75.dp, p.line),
    ) {
        Row(Modifier.padding(5.dp)) {
            tabs.forEachIndexed { i, label ->
                val tint = if (i == tab) p.accent else p.sub
                Column(
                    Modifier.weight(1f)
                        .background(
                            if (i == tab) tint.copy(alpha = .12f) else Color.Transparent,
                            CircleShape,
                        )
                        .clickable { select(i) }
                        .padding(vertical = 7.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(icons[i], null, Modifier.size(21.dp), tint)
                    Text(label, fontSize = 11.sp, color = tint, maxLines = 1)
                }
            }
        }
    }
}
