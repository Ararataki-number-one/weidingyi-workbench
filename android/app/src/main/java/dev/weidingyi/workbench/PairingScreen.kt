package dev.weidingyi.workbench

import android.Manifest
import android.content.Intent
import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.*
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.*
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*

@Composable
fun PairingScreen(previous: ConnectionManager?) {
    val c = LocalContext.current
    val scope = rememberCoroutineScope()
    val n = nav
    var scan by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var primary by remember { mutableStateOf(previous?.active?.value.orEmpty()) }
    var backup by remember {
        mutableStateOf(previous?.config?.hosts?.firstOrNull { it != primary }.orEmpty())
    }
    var code by remember { mutableStateOf("") }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            if (it) scan = true else c.tip("相机权限未开启，可手动配对")
        }
    fun connect(scanned: String? = null) {
        if (busy) return
        busy = true
        c.launchTask(scope) {
            try {
                val candidate =
                    if (scanned != null) pairing(scanned) else pairing(primary, code, backup)
                val link =
                    ConnectionManager(candidate, if (scanned == null) origin(primary) else "")
                try {
                    val verified = link.verify()
                    c.stopService(Intent(c, SseMonitorService::class.java))
                    clearSessionData()
                    n.edit = false
                    n.tab = 0
                    n.chat = null
                    withContext(Dispatchers.IO + NonCancellable) {
                        Vault.store(c.applicationContext, verified, link.active.value)
                    }
                } finally {
                    link.close()
                }
            } finally {
                busy = false
            }
        }
    }
    BackHandler(scan || previous != null) { if (scan) scan = false else n.edit = false }
    if (scan) {
        QrScanScreen({ scan = false }) {
            scan = false
            connect(it)
        }
        return
    }
    Page {
        Spacer(Modifier.height(24.dp))
        Image(
            painter = painterResource(R.drawable.undef_wordmark),
            contentDescription = "Undef",
            modifier = Modifier.height(34.dp),
            contentScale = ContentScale.Fit,
        )
        Hint("个人工作台  /  连接电脑")
        Bento {
            Heading("与电脑配对")
            Text("在电脑端打开配对二维码，使用手机扫描。")
            Button(
                { permission.launch(Manifest.permission.CAMERA) },
                Modifier.fillMaxWidth(),
                enabled = !busy,
            ) {
                Text("扫描二维码")
            }
        }
        Bento {
            Heading("手动连接")
            Field("主地址（含协议和端口）", primary) { primary = it }
            Field("备用地址（可选）", backup) { backup = it }
            Field("配对码", code, true) { code = it }
            Hint("仅在可信局域网使用 HTTP。更换地址时请重新输入配对码。")
            Button(
                { connect() },
                Modifier.fillMaxWidth(),
                enabled = !busy && primary.isNotBlank(),
            ) {
                Text(if (busy) "正在验证…" else "验证并连接")
            }
            if (previous != null) TextButton({ n.edit = false }) { Text("取消修改") }
        }
    }
}

@Composable
fun QrScanScreen(cancel: () -> Unit, accept: (String) -> Unit) {
    val c = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val preview = remember { PreviewView(c) }
    DisposableEffect(owner) {
        val executor = Executors.newSingleThreadExecutor()
        val future = ProcessCameraProvider.getInstance(c)
        val done = AtomicBoolean(false)
        val disposed = AtomicBoolean(false)
        var provider: ProcessCameraProvider? = null
        future.addListener(
            {
                if (!done.get())
                    try {
                        val camera = future.get()
                        provider = camera
                        val view =
                            Preview.Builder().build().also {
                                it.setSurfaceProvider(preview.surfaceProvider)
                            }
                        val analysis =
                            ImageAnalysis.Builder()
                                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                .build()
                        analysis.setAnalyzer(executor) { image ->
                            try {
                                val y = image.planes[0]
                                val buffer = y.buffer
                                val data = ByteArray(image.width * image.height)
                                for (row in 0 until image.height) {
                                    buffer.position(row * y.rowStride)
                                    buffer.get(data, row * image.width, image.width)
                                }
                                val source =
                                    PlanarYUVLuminanceSource(
                                        data,
                                        image.width,
                                        image.height,
                                        0,
                                        0,
                                        image.width,
                                        image.height,
                                        false,
                                    )
                                val result =
                                    QRCodeReader()
                                        .decode(BinaryBitmap(HybridBinarizer(source)))
                                        .text
                                if (done.compareAndSet(false, true))
                                    c.mainExecutor.execute { if (!disposed.get()) accept(result) }
                            } catch (_: Exception) {
                                /* Continue with the next frame. */
                            } finally {
                                image.close()
                            }
                        }
                        camera.bindToLifecycle(
                            owner,
                            CameraSelector.DEFAULT_BACK_CAMERA,
                            view,
                            analysis,
                        )
                    } catch (_: Exception) {
                        c.tip("无法使用相机，请手动连接")
                        cancel()
                    }
            },
            c.mainExecutor,
        )
        onDispose {
            disposed.set(true)
            done.set(true)
            provider?.unbindAll()
            executor.shutdown()
        }
    }
    Box(Modifier.fillMaxSize()) {
        AndroidView({ preview }, Modifier.fillMaxSize())
        Button(cancel, Modifier.align(Alignment.BottomCenter).padding(24.dp)) { Text("取消扫码") }
    }
}
