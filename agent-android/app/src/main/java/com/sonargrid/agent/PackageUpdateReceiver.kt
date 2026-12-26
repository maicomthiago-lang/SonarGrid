package com.sonargrid.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Envia heartbeat imediato ao console assim que o APK e atualizado (MY_PACKAGE_REPLACED)
 * ou quando o aparelho reinicia (BOOT_COMPLETED), atualizando automaticamente a versao no painel.
 */
class PackageUpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_MY_PACKAGE_REPLACED || action == Intent.ACTION_BOOT_COMPLETED) {
            val config = AgentConfig(context.applicationContext)
            if (config.serverUrl.isNotBlank() && config.agentToken.isNotBlank()) {
                HeartbeatWorker.enqueueImmediateAndPeriodic(context.applicationContext)
            }
        }
    }
}
