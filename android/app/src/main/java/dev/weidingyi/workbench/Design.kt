package dev.weidingyi.workbench

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import android.os.Build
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
    system("跟随系统"),
    defaultLight("原装极简浅色"),
    obsidianDark("曜石深色"),
    warmStudio("暖砂创作者"),
}

class Palette(
    val canvas: Color, val card: Color, val chat: Color, val incoming: Color,
    val ink: Color, val sub: Color, val accent: Color, val good: Color, val bad: Color,
    val warn: Color, val night: Boolean = false,
) {
    val line = ink.copy(alpha = .11f)
    val raised = ink.copy(alpha = if (night) .12f else .058f)
    val running = if (night) Color(0xFF70B5FF) else Color(0xFF0E4FB5)
    val blue = if (night) Color(0xFF1F5EC4) else Color(0xFF0E4FB5)
    val outgoing = Brush.verticalGradient(
        if (night) listOf(Color(0xFF1F5EC4), Color(0xFF134191), Color(0xFF0B285E))
        else listOf(Color(0xFF2265CE), Color(0xFF134DB2), Color(0xFF0B3584))
    )
}

val light = Palette(
    Color(0xFFF2F2F7), Color.White, Color.White, Color(0xFFE9E9EB),
    Color.Black, Color(0xFF85858B), Color(0xFF0E4FB5), Color(0xFF208038),
    Color(0xFFDB3D3B), Color(0xFFD97706),
)
val dark = Palette(
    Color.Black, Color(0xFF1C1C1E), Color.Black, Color(0xFF232326),
    Color.White, Color(0xFF98989F), Color(0xFF70B5FF), Color(0xFF30D158),
    Color(0xFFEB5C59), Color(0xFFF59E0B), night = true,
)
val warm = Palette(
    Color(0xFFEAE0CE), Color(0xFFFBF7EF), Color(0xFFFBF7EF), Color(0xFFEFE6D5),
    Color(0xFF2F2418), Color(0xFF6B5842), Color(0xFF9A5B13), Color(0xFF208038),
    Color(0xFFDB3D3B), Color(0xFFB45309),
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
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)
            .padding(bottom = if (nav.search) 0.dp else 78.dp),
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
        shape = RoundedCornerShape(18.dp),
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
fun Dot(tint: Color) = Box(Modifier.size(7.dp).background(tint, CircleShape))

@Composable
fun LargeTitle(title: String) =
    Text(title, fontWeight = FontWeight.Bold, fontSize = 32.sp, lineHeight = 40.sp)

@Composable
fun Glass(
    modifier: Modifier = Modifier,
    backdrop: GraphicsLayer? = null,
    content: @Composable RowScope.() -> Unit,
) {
    val night = p.night
    val base = p.card
    val fill = Brush.verticalGradient(listOf(
        base.copy(alpha = if (night) .93f else .79f),
        p.canvas.copy(alpha = if (night) .78f else .61f),
        base.copy(alpha = .78f),
    ))
    Box(modifier.shadow(5.dp, CircleShape, clip = false,
        ambientColor = Color.Black.copy(alpha = .16f), spotColor = Color.Black.copy(alpha = .12f))
        .clip(CircleShape)
        .border(.6.dp, Brush.verticalGradient(listOf(
            Color.White.copy(alpha = if (night) .38f else .98f), p.line, base
        )), CircleShape)) {
        if (backdrop != null && Build.VERSION.SDK_INT >= 31) {
            Canvas(Modifier.matchParentSize().graphicsLayer {
                renderEffect = BlurEffect(13.dp.toPx(), 13.dp.toPx(), TileMode.Clamp)
            }) {
                // Dock and page share a bottom center anchor, with a 12 dp lift.
                translate((size.width - backdrop.size.width) / 2f,
                    size.height + 12.dp.toPx() - backdrop.size.height) { drawLayer(backdrop) }
            }
        }
        Row(Modifier.background(fill), verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

@Composable
fun GlassButton(icon: Int, label: String, click: () -> Unit) {
    Glass {
        IconButton(click, Modifier.size(44.dp)) {
            Icon(painterResource(icon), label, Modifier.size(22.dp))
        }
    }
}

val tabs = listOf("工作台", "控屏", "桌面", "机房")

@Composable
fun CompactDock(tab: Int, backdrop: GraphicsLayer?, select: (Int) -> Unit) {
    val icons = listOf(R.drawable.ic_chat, R.drawable.ic_screen, R.drawable.ic_box, R.drawable.ic_chip)
    Glass(Modifier.padding(bottom = 12.dp).widthIn(max = 352.dp).fillMaxWidth(.88f), backdrop) {
        Row(Modifier.padding(4.dp)) {
            tabs.forEachIndexed { i, label ->
                Column(
                    Modifier.weight(1f).clip(CircleShape)
                        .background(if (i == tab) p.ink.copy(alpha = .085f) else Color.Transparent)
                        .clickable { select(i) }.padding(vertical = 5.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(painterResource(icons[i]), null, Modifier.size(25.dp), tint = p.ink)
                    Text(label, fontSize = 10.sp, lineHeight = 14.sp,
                        fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1)
                }
            }
        }
    }
}
