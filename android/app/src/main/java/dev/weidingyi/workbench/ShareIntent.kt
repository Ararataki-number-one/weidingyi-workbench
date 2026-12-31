package dev.weidingyi.workbench

object ShareIntent {
    fun clean(text: CharSequence?): String =
        text?.toString().orEmpty().replace("\r\n", "\n").replace('\r', '\n')
            .filter { it == '\n' || it == '\t' || (!it.isISOControl() && it != '\uFEFF') }
            .trim()
}
