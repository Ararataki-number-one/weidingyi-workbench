package dev.weidingyi.workbench

import android.os.Build
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.*

enum class ThemeMode(val title: String) {
    obsidianDark("碳黑工作台"),
    defaultLight("陶瓷浅色"),
    warmStudio("暖砂纸感"),
    system("跟随系统"),
}

class Palette(
    val canvas: Color,
    val card: Color,
    val chat: Color,
    val incoming: Color,
    val ink: Color,
    val sub: Color,
    val accent: Color,
    val good: Color,
    val bad: Color,
    val warn: Color,
    val brandSolid: Color,
    val userBubble: Color,
    val night: Boolean = false,
) {
    val line = if (night) Color.White.copy(alpha = .085f) else ink.copy(alpha = .085f)
    val lineStrong = if (night) Color.White.copy(alpha = .15f) else ink.copy(alpha = .15f)
    val raised = if (night) Color(0xFF1B1E26) else ink.copy(alpha = .052f)
    val running = accent
    val blue = brandSolid
    val purple = if (night) Color(0xFFC084FC) else Color(0xFF7C3AED)
    val outgoing = Brush.verticalGradient(listOf(userBubble, userBubble))
}

val dark = Palette(
    canvas = Color(0xFF0B0C10),
    card = Color(0xFF13151C),
    chat = Color(0xFF0B0C10),
    incoming = Color(0xFF181B24),
    ink = Color(0xFFF3F4F6),
    sub = Color(0xFF9EA6B5),
    accent = Color(0xFF818CF8),
    good = Color(0xFF34D399),
    bad = Color(0xFFF87171),
    warn = Color(0xFFFBBF24),
    brandSolid = Color(0xFF4338CA),
    userBubble = Color(0xFF1C202B),
    night = true,
)

val light = Palette(
    canvas = Color(0xFFFFFFFF),
    card = Color(0xFFF6F7FA),
    chat = Color(0xFFFFFFFF),
    incoming = Color(0xFFF1F3F8),
    ink = Color(0xFF111318),
    sub = Color(0xFF525866),
    accent = Color(0xFF3B38F6),
    good = Color(0xFF15803D),
    bad = Color(0xFFDC2626),
    warn = Color(0xFFB45309),
    brandSolid = Color(0xFF3B38F6),
    userBubble = Color(0xFFEEF0F6),
)

val warm = Palette(
    canvas = Color(0xFFFAF6EE),
    card = Color(0xFFF3ECE0),
    chat = Color(0xFFFAF6EE),
    incoming = Color(0xFFECE3D2),
    ink = Color(0xFF241B11),
    sub = Color(0xFF574734),
    accent = Color(0xFF8A4B0B),
    good = Color(0xFF256F36),
    bad = Color(0xFFB91C1C),
    warn = Color(0xFF9A4706),
    brandSolid = Color(0xFF8A4B0B),
    userBubble = Color(0xFFEBE1D0),
)

val colors = staticCompositionLocalOf { dark }
val p: Palette
    @Composable get() = colors.current

@Composable
fun palette(mode: ThemeMode) =
    when (mode) {
        ThemeMode.system -> if (isSystemInDarkTheme()) dark else light
        ThemeMode.obsidianDark -> dark
        ThemeMode.warmStudio -> warm
        ThemeMode.defaultLight -> light
    }

@Composable
fun Theme(mode: ThemeMode, content: @Composable () -> Unit) {
    val x = palette(mode)
    val base = if (x.night) darkColorScheme() else lightColorScheme()
    CompositionLocalProvider(colors provides x, LocalContentColor provides x.ink) {
        MaterialTheme(
            colorScheme =
                base.copy(
                    primary = x.brandSolid,
                    onPrimary = Color.White,
                    surface = x.card,
                    onSurface = x.ink,
                    background = x.canvas,
                    onBackground = x.ink,
                    surfaceVariant = x.raised,
                    onSurfaceVariant = x.sub,
                    outline = x.lineStrong,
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
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp)
            .padding(bottom = if (nav.search) 0.dp else 82.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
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
        shape = RoundedCornerShape(14.dp),
        color = p.card,
        border = BorderStroke(.75.dp, p.line),
    ) {
        Column(
            (if (click != null) Modifier.clickable(onClick = click) else Modifier).padding(15.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            content = block,
        )
    }
}

@Composable fun Heading(value: String) = Text(value, fontWeight = FontWeight.SemiBold, fontSize = 18.sp)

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
        Modifier.fillMaxWidth().background(p.raised, RoundedCornerShape(10.dp))
            .border(.75.dp, p.line, RoundedCornerShape(10.dp)).padding(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        labels.forEachIndexed { i, label ->
            Box(
                Modifier.weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (index == i) p.card else Color.Transparent)
                    .clickable { select(i) }
                    .padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = if (index == i) p.ink else p.sub,
                    fontSize = 13.sp,
                    fontWeight = if (index == i) FontWeight.SemiBold else FontWeight.Medium,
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
        shape = RoundedCornerShape(12.dp),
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
fun Dot(tint: Color) = Box(Modifier.size(7.dp).background(tint, CircleShape))

@Composable
fun LargeTitle(title: String) =
    Text(title, fontWeight = FontWeight.Bold, fontSize = 26.sp, lineHeight = 32.sp, letterSpacing = (-0.5).sp)

@Composable
fun Glass(
    modifier: Modifier = Modifier,
    backdrop: GraphicsLayer? = null,
    content: @Composable RowScope.() -> Unit,
) {
    val night = p.night
    val base = p.card
    val fill = Brush.verticalGradient(listOf(
        base.copy(alpha = if (night) .94f else .92f),
        base.copy(alpha = if (night) .90f else .86f),
    ))
    Box(
        modifier
            .shadow(8.dp, CircleShape, clip = false,
                ambientColor = Color.Black.copy(alpha = if (night) .45f else .14f),
                spotColor = Color.Black.copy(alpha = if (night) .35f else .10f))
            .clip(CircleShape)
            .border(.75.dp, p.lineStrong, CircleShape)
    ) {
        if (backdrop != null && Build.VERSION.SDK_INT >= 31) {
            Canvas(Modifier.matchParentSize().graphicsLayer {
                renderEffect = BlurEffect(14.dp.toPx(), 14.dp.toPx(), TileMode.Clamp)
            }) {
                translate((size.width - backdrop.size.width) / 2f,
                    size.height + 12.dp.toPx() - backdrop.size.height) { drawLayer(backdrop) }
            }
        }
        Row(Modifier.background(fill), verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

@Composable
fun GlassButton(icon: Int, label: String, click: () -> Unit) {
    Surface(
        shape = CircleShape,
        color = p.raised,
        border = BorderStroke(.75.dp, p.line),
    ) {
        IconButton(click, Modifier.size(40.dp)) {
            Icon(painterResource(icon), label, Modifier.size(20.dp), tint = p.ink)
        }
    }
}

val tabs = listOf("工作台", "控屏", "桌面", "机房")

@Composable
fun CompactDock(tab: Int, backdrop: GraphicsLayer?, select: (Int) -> Unit) {
    val icons = listOf(R.drawable.ic_chat, R.drawable.ic_screen, R.drawable.ic_box, R.drawable.ic_chip)
    Glass(Modifier.padding(bottom = 12.dp).widthIn(max = 356.dp).fillMaxWidth(.90f), backdrop) {
        Row(Modifier.padding(4.dp)) {
            tabs.forEachIndexed { i, label ->
                val selected = i == tab
                val tint = if (selected) p.accent else p.sub
                Column(
                    Modifier.weight(1f).clip(CircleShape)
                        .background(if (selected) p.accent.copy(alpha = .14f) else Color.Transparent)
                        .clickable { select(i) }.padding(vertical = 6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(painterResource(icons[i]), null, Modifier.size(22.dp), tint = tint)
                    Text(
                        label, fontSize = 11.sp, lineHeight = 14.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        color = tint, maxLines = 1,
                    )
                }
            }
        }
    }
}
