package com.sonargrid.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Envia heartbeat imediato ao console assim que o APK e atualizado por cima (MY_PACKAGE_REPLACED)
 * ou quando o aparelho reinicia (BOOT_COMPLETED), limpando caches OTA e notificando conclusao.
 */
class PackageUpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val appCtx = context.applicationContext
        if (action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            val config = AgentConfig(appCtx)
            ApkUpdater.cleanupCachedApks(appCtx)
            config.pendingUpdateVersion = ""
            config.pendingUpdateUrl = ""
            config.pendingUpdateSha256 = ""
            config.lastStatus = "Atualizado com sucesso para v${InventoryCollector.AGENT_VERSION}!"
            HeartbeatWorker.showUpgradeCompletedNotification(appCtx, InventoryCollector.AGENT_VERSION)
            if (config.serverUrl.isNotBlank() && config.agentToken.isNotBlank()) {
                HeartbeatWorker.enqueueImmediateAndPeriodic(appCtx)
            }
        } else if (action == Intent.ACTION_BOOT_COMPLETED) {
            val config = AgentConfig(appCtx)
            if (config.serverUrl.isNotBlank() && config.agentToken.isNotBlank()) {
                HeartbeatWorker.enqueueImmediateAndPeriodic(appCtx)
            }
        }
    }
}
