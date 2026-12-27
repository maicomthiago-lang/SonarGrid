package com.sonargrid.agent

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.provider.Settings
import java.security.MessageDigest
import java.util.UUID

class AgentConfig(private val appContext: Context) {
    private val prefs = appContext.getSharedPreferences("sonargrid_agent", Context.MODE_PRIVATE)

    private fun normalizeUrl(raw: String): String {
        val u = raw.trim().trimEnd('/')
        if (Regex("^https?://sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\\.vercel\\.app$", RegexOption.IGNORE_CASE).matches(u)) {
            return "https://sonargrid-agent.vercel.app"
        }
        return u
    }

    var serverUrl: String
        get() {
            val saved = prefs.getString("server_url", "")?.trim() ?: ""
            return normalizeUrl(saved.ifBlank { BuildConfig.DEFAULT_SERVER_URL })
        }
        set(value) = prefs.edit().putString("server_url", normalizeUrl(value)).apply()

    var agentToken: String
        get() {
            val saved = prefs.getString("agent_token", "")?.trim() ?: ""
            return saved.ifBlank { BuildConfig.DEFAULT_AGENT_TOKEN }
        }
        set(value) = prefs.edit().putString("agent_token", value.trim()).apply()

    var groupName: String
        get() {
            val saved = prefs.getString("group_name", "")?.trim() ?: ""
            return saved.ifBlank { BuildConfig.DEFAULT_GROUP_NAME.ifBlank { "Mobile" } }
        }
        set(value) = prefs.edit().putString("group_name", value.trim()).apply()

    var lastStatus: String
        get() = prefs.getString("last_status", "Aguardando configuração") ?: "Aguardando configuração"
        set(value) = prefs.edit().putString("last_status", value).apply()

    var pendingUpdateVersion: String
        get() = prefs.getString("pending_update_version", "") ?: ""
        set(value) = prefs.edit().putString("pending_update_version", value.trim()).apply()

    var pendingUpdateUrl: String
        get() = prefs.getString("pending_update_url", "") ?: ""
        set(value) = prefs.edit().putString("pending_update_url", value.trim()).apply()

    var pendingUpdateSha256: String
        get() = prefs.getString("pending_update_sha256", "") ?: ""
        set(value) = prefs.edit().putString("pending_update_sha256", value.trim().lowercase()).apply()

    @SuppressLint("HardwareIds")
    fun getOrCreateHostId(): String {
        val existing = prefs.getString("host_id", null)
        if (!existing.isNullOrBlank()) return existing

        val androidId = try {
            Settings.Secure.getString(appContext.contentResolver, Settings.Secure.ANDROID_ID) ?: ""
        } catch (_: Exception) {
            ""
        }
        val seed = if (androidId.length >= 8) androidId else UUID.randomUUID().toString()
        val raw = "${Build.MANUFACTURER}:${Build.MODEL}:$seed"
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(raw.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
            .take(12)
        val safeModel = Build.MODEL
            .lowercase()
            .replace(Regex("[^a-z0-9-]"), "-")
            .take(18)
            .ifBlank { "android" }
        val newId = "$safeModel-$digest"
        prefs.edit().putString("host_id", newId).apply()
        return newId
    }
}
