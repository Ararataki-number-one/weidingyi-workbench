package dev.weidingyi.workbench

data class Inline(val text: String, val bold: Boolean = false, val code: Boolean = false)
sealed interface MarkdownBlock {
    data class Code(val language: String, val body: String) : MarkdownBlock
    data class Line(val level: Int, val marker: String, val spans: List<Inline>) : MarkdownBlock
}

private val prefix = Regex("""^\s*(#{1,3}|[-+*]|\d+[.)])\s+""")
private val token = Regex("""`([^`]+)`|\*\*(.+?)\*\*""")

private fun inlineParts(line: String) = buildList {
    var cursor = 0
    for (match in token.findAll(line)) {
        if (cursor < match.range.first) add(Inline(line.substring(cursor, match.range.first)))
        val literal = match.groups[1]?.value
        if (literal != null) add(Inline(literal, code = true))
        else add(Inline(match.groupValues[2], bold = true))
        cursor = match.range.last + 1
    }
    if (cursor < line.length) add(Inline(line.substring(cursor)))
}

fun parseMarkdown(content: String): List<MarkdownBlock> = buildList {
    var language: String? = null
    val lines = mutableListOf<String>()
    for (line in content.lineSequence()) {
        val trimmed = line.trim()
        val lang = language
        if (lang != null) {
            if (trimmed == "```") {
                add(MarkdownBlock.Code(lang, lines.joinToString("\n")))
                lines.clear()
                language = null
            } else lines.add(line)
        } else if (trimmed.startsWith("```")) {
            language = trimmed.drop(3).trim().substringBefore(' ')
        } else {
            val match = prefix.find(line)
            val tag = match?.groupValues?.get(1).orEmpty()
            val level = if (tag.startsWith("#")) tag.length else 0
            val marker = when {
                tag.isEmpty() || level > 0 -> ""
                tag.first().isDigit() -> tag.dropLast(1) + "."
                else -> "•"
            }
            add(MarkdownBlock.Line(level, marker, inlineParts(line.drop(match?.value?.length ?: 0))))
        }
    }
    language?.let { add(MarkdownBlock.Code(it, lines.joinToString("\n"))) }
}
