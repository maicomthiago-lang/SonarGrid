package com.sonargrid.agent

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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

        fun sendHeartbeatNow(context: Context, config: AgentConfig): Pair<Boolean, String> {
            val serverUrl = config.serverUrl
            val token = config.agentToken
            if (serverUrl.isBlank() || token.isBlank()) {
                val msg = "Informe a URL do servidor e o Token."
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
                            val apkUrl = upd.optString("apk_url", "")
                            if (latestVer.isNotBlank() && apkUrl.isNotBlank()) {
                                showUpdateNotification(context, latestVer, apkUrl)
                                updateNote = " · Atualização v$latestVer disponível!"
                            }
                        }
                    } catch (_: Exception) {
                    }
                    val msg = "Enviado com sucesso às $now (HTTP $code)$updateNote"
                    config.lastStatus = msg
                    Pair(true, msg)
                } else {
                    val msg = "Falha no servidor às $now (HTTP $code)"
                    config.lastStatus = msg
                    Pair(false, msg)
                }
            } catch (e: Exception) {
                val msg = "Erro de conexão: ${e.message ?: e.javaClass.simpleName}"
                config.lastStatus = msg
                Pair(false, msg)
            }
        }

        private fun showUpdateNotification(context: Context, version: String, apkUrl: String) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val channel = NotificationChannel(
                        UPDATE_CHANNEL_ID,
                        "Atualizações SonarGrid",
                        NotificationManager.IMPORTANCE_DEFAULT
                    )
                    nm.createNotificationChannel(channel)
                }
                val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse(apkUrl)).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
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
                    .setContentText("Toque para baixar e instalar a atualização.")
                    .setContentIntent(pending)
                    .setAutoCancel(true)
                    .build()
                nm.notify(UPDATE_NOTIF_ID, notif)
            } catch (_: Exception) {
            }
        }
    }
}
