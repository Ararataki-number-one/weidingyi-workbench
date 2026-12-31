package dev.weidingyi.workbench

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*

@Composable
fun MarkdownText(content: String) {
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val ink = LocalContentColor.current
    val codeStyle = SpanStyle(fontFamily = FontFamily.Monospace, background = ink.copy(alpha = .09f))
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        remember(content) { parseMarkdown(content) }.forEach { block ->
            when (block) {
                is MarkdownBlock.Code -> Surface(
                    color = Color(0xFF101927), contentColor = Color(0xFFE1EDFF),
                    shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()
                ) {
                    Column(Modifier.padding(horizontal = 12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(block.language.ifBlank { "代码" }, Modifier.weight(1f),
                                color = Color(0xFFA6C9FC), fontSize = 13.sp, maxLines = 1)
                            TextButton({
                                clipboard.setText(AnnotatedString(block.body))
                                context.tip("代码已复制")
                            }) { Text("复制代码", color = Color(0xFFA6C9FC)) }
                        }
                        Text(block.body, Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 14.dp),
                            fontFamily = FontFamily.Monospace, fontSize = 14.sp, softWrap = false)
                    }
                }
                is MarkdownBlock.Line -> if (block.spans.isEmpty()) Spacer(Modifier.height(4.dp))
                else Row {
                    if (block.marker.isNotEmpty()) Text(block.marker + "  ", color = ink.copy(alpha = .62f))
                    Text(buildAnnotatedString {
                        block.spans.forEach {
                            when {
                                it.code -> withStyle(codeStyle) { append(it.text) }
                                it.bold -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(it.text) }
                                else -> append(it.text)
                            }
                        }
                    }, fontSize = when (block.level) {
                        1 -> 23.sp
                        2 -> 20.sp
                        3 -> 18.sp
                        else -> 16.sp
                    }, fontWeight = if (block.level > 0) FontWeight.Bold else FontWeight.Normal)
                }
            }
        }
    }
}
