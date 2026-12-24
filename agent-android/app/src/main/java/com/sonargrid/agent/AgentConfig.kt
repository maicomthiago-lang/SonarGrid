package com.sonargrid.agent

import android.content.Context
import android.os.Build
import java.security.MessageDigest
import java.util.UUID

class AgentConfig(context: Context) {
    private val prefs = context.getSharedPreferences("sonargrid_agent", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString("server_url", "")?.trim()?.trimEnd('/') ?: ""
        set(value) = prefs.edit().putString("server_url", value.trim().trimEnd('/')).apply()

    var agentToken: String
        get() = prefs.getString("agent_token", "")?.trim() ?: ""
        set(value) = prefs.edit().putString("agent_token", value.trim()).apply()

    var groupName: String
        get() = prefs.getString("group_name", "Mobile")?.trim().takeUnless { it.isNullOrEmpty() } ?: "Mobile"
        set(value) = prefs.edit().putString("group_name", value.trim()).apply()

    var lastStatus: String
        get() = prefs.getString("last_status", "Aguardando configuração") ?: "Aguardando configuração"
        set(value) = prefs.edit().putString("last_status", value).apply()

    fun getOrCreateHostId(): String {
        val existing = prefs.getString("host_id", null)
        if (!existing.isNullOrBlank()) return existing

        val raw = "${Build.MANUFACTURER}:${Build.MODEL}:${UUID.randomUUID()}"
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
