package com.sonargrid.agent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipFile

object ApkUpdater {

    fun canInstallPackages(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    fun openUnknownSourcesSettings(activity: Activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}")
                )
                activity.startActivity(intent)
                return
            } catch (_: Exception) {
            }
        }
        try {
            activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
        } catch (_: Exception) {
        }
    }

    fun cleanupCachedApks(context: Context) {
        try {
            val dir = File(context.cacheDir, "ota")
            if (dir.exists()) {
                dir.listFiles()?.forEach { runCatching { it.delete() } }
            }
        } catch (_: Exception) {
        }
    }

    private fun openFollowingRedirects(rawUrl: String, maxHops: Int = 6): HttpURLConnection {
        var currentUrl = rawUrl
        for (hop in 0 until maxHops) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20000
                readTimeout = 60000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "SonarGridAgent/${InventoryCollector.AGENT_VERSION}")
                setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*")
            }
            val code = conn.responseCode
            if (code in listOf(301, 302, 303, 307, 308)) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc.isNullOrBlank()) {
                    throw IllegalStateException("Redirecionamento sem destino (HTTP $code)")
                }
                currentUrl = URL(URL(currentUrl), loc).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("Muitos redirecionamentos ao baixar o APK.")
    }

    fun downloadAndLaunchInstall(
        context: Context,
        apkUrl: String,
        version: String,
        expectedSha256: String,
        onProgress: (String) -> Unit
    ): Pair<Boolean, String> {
        val cleanVer = version.trim().trimStart('v', 'V').ifBlank { "latest" }
        val otaDir = File(context.cacheDir, "ota")
        if (!otaDir.exists() && !otaDir.mkdirs()) {
            return Pair(false, "Não foi possível criar diretório temporário de atualização.")
        }
        cleanupCachedApks(context)

        val partFile = File(otaDir, "SonarGridAgent-v${cleanVer}.apk.part")
        val destFile = File(otaDir, "SonarGridAgent-v${cleanVer}.apk")

        var conn: HttpURLConnection? = null
        return try {
            onProgress("Conectando para baixar atualização v$cleanVer...")
            conn = openFollowingRedirects(apkUrl)
            val code = conn.responseCode
            if (code !in 200..299) {
                return Pair(false, "Falha ao baixar APK v$cleanVer (HTTP $code).")
            }

            val totalBytes = conn.contentLengthLong
            val sha = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            var lastPct = -1

            conn.inputStream.use { input ->
                FileOutputStream(partFile).use { output ->
                    val buf = ByteArray(65536)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        sha.update(buf, 0, read)
                        downloaded += read
                        if (totalBytes > 0) {
                            val pct = ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100)
                            if (pct >= lastPct + 5) {
                                lastPct = pct
                                onProgress("Baixando atualização v$cleanVer... $pct%")
                            }
                        } else if (downloaded % (256 * 1024) < 65536) {
                            val mb = String.format("%.1f", downloaded / (1024.0 * 1024.0))
                            onProgress("Baixando atualização v$cleanVer... ${mb} MB")
                        }
                    }
                    output.flush()
                }
            }

            if (downloaded < 200_000L) {
                partFile.delete()
                return Pair(false, "Arquivo APK baixado é inválido ou incompleto (${downloaded} bytes).")
            }

            val actualSha = sha.digest().joinToString("") { "%02x".format(it) }.lowercase()
            val cleanExpected = expectedSha256.trim().lowercase()
            if (cleanExpected.length == 64 && actualSha != cleanExpected) {
                partFile.delete()
                return Pair(false, "Falha na verificação SHA-256 do APK baixado. Tente novamente.")
            }

            // Garante que o ZIP/APK está íntegro antes de entregar ao instalador do Android
            try {
                ZipFile(partFile).use { zf ->
                    if (zf.getEntry("AndroidManifest.xml") == null) {
                        partFile.delete()
                        return Pair(false, "Pacote baixado não contém AndroidManifest.xml válido.")
                    }
                }
            } catch (ze: Exception) {
                partFile.delete()
                return Pair(false, "Pacote APK corrompido no download: ${ze.message}")
            }

            if (destFile.exists()) destFile.delete()
            if (!partFile.renameTo(destFile)) {
                partFile.copyTo(destFile, overwrite = true)
                partFile.delete()
            }

            onProgress("Iniciando atualização por cima para v$cleanVer...")
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                destFile
            )
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
                putExtra(Intent.EXTRA_RETURN_RESULT, false)
            }
            context.startActivity(installIntent)
            Pair(true, "Instalador do Android aberto para v$cleanVer — toque em 'Atualizar' para concluir sem desinstalar.")
        } catch (e: Exception) {
            runCatching { partFile.delete() }
            Pair(false, "Erro ao baixar/instalar atualização: ${e.message ?: e.javaClass.simpleName}")
        } finally {
            runCatching { conn?.disconnect() }
        }
    }
}
