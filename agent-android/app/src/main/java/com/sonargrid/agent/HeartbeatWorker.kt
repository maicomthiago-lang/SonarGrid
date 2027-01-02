package com.sonargrid.agent

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

class HeartbeatWorker(
    appContext: Context,
    params: WorkerParameters
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val config = AgentConfig(applicationContext)
        val ok = sendHeartbeatNow(applicationContext, config)
        return if (ok.first) Result.success() else Result.retry()
    }

    companion object {
        private const val UPDATE_CHANNEL_ID = "sonargrid_updates"
        private const val UPDATE_NOTIF_ID = 3201
        private const val UPDATED_DONE_NOTIF_ID = 3202
        const val EXTRA_AUTO_START_UPDATE = "auto_start_update"

        fun parseSemver(v: String): IntArray {
            val cleaned = v.trim().trimStart('v', 'V').substringBefore('-')
            val parts = Regex("\\d+").findAll(cleaned).map { it.value.toIntOrNull() ?: 0 }.toList()
            return intArrayOf(
                parts.getOrElse(0) { 0 },
                parts.getOrElse(1) { 0 },
                parts.getOrElse(2) { 0 }
            )
        }

        fun isNewerVersion(candidate: String, current: String): Boolean {
            if (candidate.isBlank()) return false
            val cand = parseSemver(candidate)
            val cur = parseSemver(current)
            for (i in 0..2) {
                if (cand[i] > cur[i]) return true
                if (cand[i] < cur[i]) return false
            }
            return false
        }

        fun enqueueImmediateAndPeriodic(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val immediateReq = OneTimeWorkRequestBuilder<HeartbeatWorker>()
                .setConstraints(constraints)
                .build()

            val periodicReq = PeriodicWorkRequestBuilder<HeartbeatWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()

            val wm = WorkManager.getInstance(context)
            wm.enqueueUniqueWork("sonargrid_heartbeat_once", ExistingWorkPolicy.REPLACE, immediateReq)
            wm.enqueueUniquePeriodicWork("sonargrid_heartbeat", ExistingPeriodicWorkPolicy.UPDATE, periodicReq)
        }

        fun checkLatestUpdatePublic(
            context: Context,
            config: AgentConfig,
            serverUrl: String,
        ): String {
            if (serverUrl.isBlank()) return ""
            return try {
                val url = URL("$serverUrl/api/agent/latest")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10000
                    readTimeout = 10000
                    setRequestProperty("User-Agent", "SonarGridAgent/${InventoryCollector.AGENT_VERSION}")
                }
                val code = conn.responseCode
                val body = try {
                    if (code in 200..299) conn.inputStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "" else ""
                } catch (_: Exception) {
                    ""
                }
                conn.disconnect()
                if (code !in 200..299 || body.isBlank()) return ""

                val json = JSONObject(body)
                val latestVer = json.optString("version", "").trim().trimStart('v', 'V')
                val apkUrl = json.optString("apk_versioned_url", "").ifBlank {
                    json.optString("apk_url", "")
                }.trim()
                val apkSha = json.optString("apk_sha256", "").trim().lowercase()
                if (isNewerVersion(latestVer, InventoryCollector.AGENT_VERSION) && apkUrl.isNotBlank()) {
                    config.pendingUpdateVersion = latestVer
                    config.pendingUpdateUrl = apkUrl
                    config.pendingUpdateSha256 = apkSha
                    showUpdateNotification(context, latestVer)
                    " · Nova versão v$latestVer disponível! Toque em Atualizar Agente."
                } else if (!isNewerVersion(config.pendingUpdateVersion, InventoryCollector.AGENT_VERSION)) {
                    config.pendingUpdateVersion = ""
                    config.pendingUpdateUrl = ""
                    config.pendingUpdateSha256 = ""
                    ""
                } else {
                    ""
                }
            } catch (_: Exception) {
                ""
            }
        }

        fun sendHeartbeatNow(context: Context, config: AgentConfig): Pair<Boolean, String> {
            val serverUrl = config.serverUrl
            val token = config.agentToken
            if (token.isNotBlank()) config.agentToken = token
            if (serverUrl.isBlank() || token.isBlank()) {
                val updateNote = if (serverUrl.isNotBlank()) checkLatestUpdatePublic(context, config, serverUrl) else ""
                val msg = "Informe a URL do servidor e o Token.$updateNote"
                config.lastStatus = msg
                return Pair(false, msg)
            }

            return try {
                val payload = InventoryCollector.collectHeartbeatPayload(context, config)
                val url = URL("$serverUrl/api/agent/heartbeat")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15000
                    readTimeout = 20000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    setRequestProperty("X-Agent-Token", token)
                    setRequestProperty("User-Agent", "SonarGridAgent/${InventoryCollector.AGENT_VERSION}")
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(payload.toString())
                    writer.flush()
                }
                val code = conn.responseCode
                val respBody = try {
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                } catch (_: Exception) {
                    ""
                }
                conn.disconnect()

                val now = SimpleDateFormat("dd/MM HH:mm:ss", Locale.getDefault()).format(Date())
                if (code in 200..299) {
                    var updateNote = ""
                    try {
                        val json = JSONObject(respBody)
                        val upd = json.optJSONObject("update")
                        if (upd != null && upd.optBoolean("available", false)) {
                            val latestVer = upd.optString("latest_version", "")
                            val apkUrl = upd.optString("apk_versioned_url", "").ifBlank {
                                upd.optString("apk_url", "")
                            }
                            val apkSha = upd.optString("apk_sha256", "")
                            if (isNewerVersion(latestVer, InventoryCollector.AGENT_VERSION) && apkUrl.isNotBlank()) {
                                config.pendingUpdateVersion = latestVer
                                config.pendingUpdateUrl = apkUrl
                                config.pendingUpdateSha256 = apkSha
                                showUpdateNotification(context, latestVer)
                                updateNote = " · Nova versão v$latestVer disponível! Toque em Atualizar Agente."
                            } else {
                                config.pendingUpdateVersion = ""
                                config.pendingUpdateUrl = ""
                                config.pendingUpdateSha256 = ""
                            }
                        } else if (!isNewerVersion(config.pendingUpdateVersion, InventoryCollector.AGENT_VERSION)) {
                            config.pendingUpdateVersion = ""
                            config.pendingUpdateUrl = ""
                            config.pendingUpdateSha256 = ""
                        }
                        applyTokenSync(config, json.optJSONObject("token_sync"))
                        val scanReq = json.optJSONObject("scan_request")
                        if (scanReq != null) {
                            val reqId = scanReq.optString("id", "")
                            val reqSubnet = scanReq.optString("subnet", "")
                            if (reqId.isNotBlank()) {
                                Thread {
                                    LanScanner.scanAndReport(context, config, reqSubnet, reqId)
                                }.start()
                            }
                        }
                    } catch (_: Exception) {
                    }
                    val msg = "Enviado com sucesso às $now (v${InventoryCollector.AGENT_VERSION})$updateNote"
                    config.lastStatus = msg
                    Pair(true, msg)
                } else {
                    val updateNote = checkLatestUpdatePublic(context, config, serverUrl)
                    val base = if (code == 401 || code == 403) {
                        "Token inválido ou não autorizado às $now (HTTP $code)"
                    } else {
                        "Falha no servidor às $now (HTTP $code)"
                    }
                    val msg = "$base$updateNote"
                    config.lastStatus = msg
                    Pair(false, msg)
                }
            } catch (e: Exception) {
                val msg = "Erro de conexão: ${e.message ?: e.javaClass.simpleName}"
                config.lastStatus = msg
                Pair(false, msg)
            }
        }

        /** Aplica o token da organização deste aparelho, só depois de chegar à versão exigida. */
        private fun applyTokenSync(config: AgentConfig, sync: JSONObject?) {
            if (sync == null) return
            val newToken = sync.optString("token", "").trim()
            val after = sync.optString("apply_after_version", "")
            if (newToken.length !in 4..128 || newToken.any { it.isWhitespace() || it.isISOControl() }) return
            if (isNewerVersion(after, InventoryCollector.AGENT_VERSION)) return
            config.agentToken = newToken
        }

        private fun ensureChannel(nm: NotificationManager) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    UPDATE_CHANNEL_ID,
                    "Atualizações SonarGrid",
                    NotificationManager.IMPORTANCE_HIGH
                )
                nm.createNotificationChannel(channel)
            }
        }

        private fun showUpdateNotification(context: Context, version: String) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                ensureChannel(nm)
                val openIntent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                    putExtra(EXTRA_AUTO_START_UPDATE, true)
                }
                val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                val pending = PendingIntent.getActivity(context, 0, openIntent, piFlags)
                val notif = NotificationCompat.Builder(context, UPDATE_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.stat_sys_download_done)
                    .setContentTitle("SonarGrid Agent v$version disponível")
                    .setContentText("Toque aqui para atualizar diretamente pelo aplicativo (sem desinstalar).")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(pending)
                    .setAutoCancel(true)
                    .build()
                nm.notify(UPDATE_NOTIF_ID, notif)
            } catch (_: Exception) {
            }
        }

        fun showUpgradeCompletedNotification(context: Context, version: String) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                ensureChannel(nm)
                nm.cancel(UPDATE_NOTIF_ID)
                val openIntent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                val pending = PendingIntent.getActivity(context, 1, openIntent, piFlags)
                val notif = NotificationCompat.Builder(context, UPDATE_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.stat_sys_download_done)
                    .setContentTitle("SonarGrid atualizado com sucesso!")
                    .setContentText("O agente foi atualizado para v$version mantendo todas as configurações.")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(pending)
                    .setAutoCancel(true)
                    .build()
                nm.notify(UPDATED_DONE_NOTIF_ID, notif)
            } catch (_: Exception) {
            }
        }
    }
}
