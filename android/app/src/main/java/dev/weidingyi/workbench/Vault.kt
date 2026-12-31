package dev.weidingyi.workbench

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties.*
import android.util.Base64
import java.security.KeyStore
import javax.crypto.*
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.MutableStateFlow

object Vault {
    val current = MutableStateFlow<ConnectionManager?>(null)
    private const val alias = "hub_credentials"

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return store.getKey(alias, null) as? SecretKey
            ?: KeyGenerator.getInstance(KEY_ALGORITHM_AES, "AndroidKeyStore").run {
                init(
                    KeyGenParameterSpec.Builder(alias, PURPOSE_ENCRYPT or PURPOSE_DECRYPT)
                        .setBlockModes(BLOCK_MODE_GCM)
                        .setEncryptionPaddings(ENCRYPTION_PADDING_NONE)
                        .build()
                )
                generateKey()
            }
    }

    private fun prefs(c: Context) = c.getSharedPreferences("workbench", Context.MODE_PRIVATE)

    @Synchronized
    fun load(c: Context) {
        if (current.value != null) return
        val value = prefs(c).getString("sealed", null) ?: return
        runCatching {
            val bytes = Base64.decode(value, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
            val p = parse(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
            install(
                c,
                Pairing(p.s("lan"), p.s("tunnel"), p.s("token")),
                prefs(c).getInt("route", 0),
            )
        }
    }

    private fun install(c: Context, p: Pairing, index: Int) {
        val pref = prefs(c)
        current.value?.close()
        current.value =
            ConnectionManager(p, p.hosts.getOrNull(index).orEmpty()) {
                pref.edit().putInt("route", p.hosts.indexOf(it)).apply()
            }
    }

    @Synchronized
    fun store(c: Context, p: Pairing, host: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val plain = obj("lan" to p.lan, "tunnel" to p.tunnel, "token" to p.token).toString()
        val data =
            Base64.encodeToString(cipher.iv + cipher.doFinal(plain.toByteArray()), Base64.NO_WRAP)
        val index = p.hosts.indexOf(host)
        check(prefs(c).edit().putString("sealed", data).putInt("route", index).commit())
        install(c, p, index)
        WeidingyiWidgetProvider.refresh(c)
    }

    @Synchronized
    fun clear(c: Context) {
        current.value?.close()
        current.value = null
        prefs(c).edit().remove("sealed").remove("route").apply()
        WeidingyiWidgetProvider.refresh(c)
    }
}
