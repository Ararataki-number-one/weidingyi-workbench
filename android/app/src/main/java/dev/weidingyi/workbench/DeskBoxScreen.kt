package dev.weidingyi.workbench

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*

@Composable
fun DeskBoxScreen() {
    var section by remember { mutableIntStateOf(0) }
    var revision by remember { mutableIntStateOf(0) }
    watchEvents {
        if (it.name in listOf("state_update", "clipboard_update", "island_update")) revision++
    }
    Page {
        Heading("桌面互通")
        Segments(listOf("文件", "剪贴板", "待办", "便签"), section) { section = it }
        key(section) {
            if (section == 0) Files(revision)
            else {
                val state = remote("productivity/state", revision, 15000)
                val kind = listOf("", "clipboard", "todos", "notes")[section]
                Records(kind, state.rows(kind)) { revision++ }
            }
        }
    }
}

@Composable
private fun Files(revision: Int) {
    val n = nav
    var box by remember { mutableStateOf<Obj?>(null) }
    var path by remember { mutableStateOf("") }
    val current = box
    if (current == null) {
        val state = remote("deskbox/boxes", revision)
        state
            .rows("boxes")
            .ifEmpty { state.rows("items") }
            .forEach { entry ->
                Bento(click = { box = entry }) {
                    Text(entry.s("name", entry.s("title", "文件夹")))
                    Hint(entry.s("path"))
                }
            }
    } else {
        fun up() {
            if (path == "") box = null else path = path.substringBeforeLast('/', "")
        }
        androidx.activity.compose.BackHandler { up() }
        TextButton({ up() }) { Text("← 上一级") }
        val state =
            remote("deskbox/boxes/${enc(current.s("id"))}/files?subpath=${enc(path)}", revision)
        val base = current.s("path", current.s("rootPath", current.s("root")))
        val sep = if (base.contains('\\')) "\\" else "/"
        val cwd =
            state.s(
                "absolutePath",
                state.s(
                    "cwd",
                    if (base.isBlank()) ""
                    else base.trimEnd('/', '\\') + sep + path.replace("/", sep),
                ),
            )
        Hint(cwd.ifBlank { current.s("name") + "/" + path })
        Button({ n.open(Chat(cwd = cwd)) }, enabled = cwd.isNotBlank()) { Text("让 Codex 在此目录干活") }
        state
            .rows("files")
            .ifEmpty { state.rows("entries") }
            .ifEmpty { state.rows("items") }
            .forEach { file ->
                val dir =
                    file.s("type") in listOf("dir", "folder", "directory") ||
                        file.s("isDirectory", file.s("isDir")) == "true"
                val name = file.s("name")
                Bento(
                    click =
                        if (dir)
                            ({
                                path =
                                    listOf(path, name).filter(String::isNotBlank).joinToString("/")
                            })
                        else null
                ) {
                    Text(if (dir) "▸  $name" else name)
                    if (!dir) Hint(file.s("size", "—") + " B  " + file.s("mtime", file.s("modifiedAt")))
                }
            }
    }
}

@Composable
private fun Records(kind: String, rows: List<Obj>, refresh: () -> Unit) {
    val h = hub
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val n = nav
    val todo = kind == "todos"
    val clip = kind == "clipboard"
    val base = "productivity/$kind"
    var draft by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf("") }
    var dispatching by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf("") }
    val manager = remember { c.getSystemService(ClipboardManager::class.java)!! }
    fun copy(value: String) {
        require(value.isNotEmpty())
        manager.setPrimaryClip(ClipData.newPlainText("Undef", value))
        c.tip("已复制到手机")
    }
    fun save(value: String, push: Boolean = false) {
        val id = if (push) "" else editing
        val body =
            when {
                clip -> obj("text" to value, "source" to "android", "push" to push)
                kind == "notes" ->
                    obj(
                        "title" to value.lineSequence().firstOrNull()?.take(48).orEmpty().ifBlank { "速记" },
                        "content" to value,
                    )
                else -> obj("text" to value)
            }
        c.launchTask(scope) {
            if (id.isEmpty()) h.api(base, body) else h.api("$base/${enc(id)}", body, "PATCH")
            if (!push) {
                draft = ""
                editing = ""
            }
            refresh()
            c.tip(if (push) "已推送到电脑" else "已保存")
        }
    }
    if (clip) {
        Button(
            {
                val value = manager.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
                if (value.isNotBlank()) save(value, true) else c.tip("手机剪贴板没有文字")
            },
            Modifier.fillMaxWidth(),
        ) {
            Text("手机剪贴板 → Windows")
        }
        OutlinedButton(
            {
                c.launchTask(scope) {
                    val r = h.api("$base?pull=1")
                    copy(
                        r.rows("items").firstOrNull()?.s("text").orEmpty().ifBlank {
                            r.s(
                                "text",
                                r.o("clipboard")
                                    .s(
                                        "text",
                                        r.o("item")
                                            .s(
                                                "text",
                                                r.rows("clipboard").firstOrNull()?.s("text").orEmpty(),
                                            ),
                                    ),
                            )
                        }
                    )
                    refresh()
                }
            },
            Modifier.fillMaxWidth(),
        ) {
            Text("Windows → 手机剪贴板")
        }
    }
    Field(if (todo) "待办内容" else if (clip) "剪贴板文字" else "速记便签", draft, multi = true) { draft = it }
    Strip {
        Button({ save(draft) }, enabled = draft.isNotBlank()) {
            Text(if (editing == "") "添加" else "保存修改")
        }
        if (editing != "")
            TextButton({
                editing = ""
                draft = ""
            }) {
                Text("取消")
            }
    }
    rows.forEach { row ->
        val id = row.s("id")
        val value = row.s("text", row.s("content", row.s("title")))
        Bento {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (todo)
                    Checkbox(
                        row.s("done", row.s("completed")) == "true",
                        { checked ->
                            c.launchTask(scope) {
                                h.api("$base/${enc(id)}", obj("done" to checked), "PATCH")
                                refresh()
                            }
                        },
                    )
                Text(value)
            }
            Strip {
                if (todo)
                    providers.forEach { provider ->
                        TextButton(
                            {
                                dispatching = true
                                c.launchTask(scope) {
                                    try {
                                        val job =
                                            h.api(
                                                "ai/send",
                                                obj(
                                                    "provider" to provider,
                                                    "prompt" to value,
                                                    "mode" to
                                                        "queue".takeIf { provider == "codex" },
                                                    "approvalMode" to "auto",
                                                ),
                                            )
                                        n.open(
                                            Chat(
                                                provider,
                                                job.s("sessionId", job.s("conversationId")),
                                                value,
                                                job = job.s("jobId"),
                                            )
                                        )
                                    } finally {
                                        dispatching = false
                                    }
                                }
                            },
                            enabled = !dispatching && value.isNotBlank(),
                        ) {
                            Text("派给 $provider")
                        }
                    }
                if (clip) TextButton({ if (value.isNotBlank()) copy(value) }) { Text("复制") }
                TextButton({
                    draft = value
                    editing = id
                }) {
                    Text("编辑")
                }
                TextButton({ deleting = id }) { Text("删除", color = p.bad) }
            }
        }
    }
    if (deleting != "")
        AlertDialog(
            onDismissRequest = { deleting = "" },
            title = { Text("删除这条记录？") },
            dismissButton = { TextButton({ deleting = "" }) { Text("取消") } },
            confirmButton = {
                TextButton({
                    val id = deleting
                    deleting = ""
                    c.launchTask(scope) {
                        h.api("$base/${enc(id)}", method = "DELETE")
                        refresh()
                    }
                }) {
                    Text("删除", color = p.bad)
                }
            },
        )
}
