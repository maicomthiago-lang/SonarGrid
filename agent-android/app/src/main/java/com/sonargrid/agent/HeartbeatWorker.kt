package com.sonargrid.agent

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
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
                conn.disconnect()

                val now = SimpleDateFormat("dd/MM HH:mm:ss", Locale.getDefault()).format(Date())
                if (code in 200..299) {
                    val msg = "Enviado com sucesso às $now (HTTP $code)"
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
    }
}
