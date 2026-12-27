package com.sonargrid.agent

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var config: AgentConfig
    private lateinit var inpServer: EditText
    private lateinit var inpToken: EditText
    private lateinit var inpGroup: EditText
    private lateinit var txtStatus: TextView
    private lateinit var txtDevice: TextView
    private lateinit var btnUpdateNow: Button
    private lateinit var btnSend: Button
    private lateinit var btnSchedule: Button
    private lateinit var btnNetScan: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        config = AgentConfig(this)
        requestNotificationPermissionIfNeeded()

        inpServer = findViewById(R.id.inp_server_url)
        inpToken = findViewById(R.id.inp_agent_token)
        inpGroup = findViewById(R.id.inp_group_name)
        txtStatus = findViewById(R.id.txt_status)
        txtDevice = findViewById(R.id.txt_device_info)
        btnUpdateNow = findViewById(R.id.btn_update_now)
        btnSend = findViewById(R.id.btn_send_now)
        btnSchedule = findViewById(R.id.btn_schedule)
        btnNetScan = findViewById(R.id.btn_net_scan)

        inpServer.setText(config.serverUrl)
        inpToken.setText(config.agentToken)
        inpGroup.setText(config.groupName)
        txtStatus.text = config.lastStatus
        txtDevice.text = "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}\nVersão: v${InventoryCollector.AGENT_VERSION} · ID: ${config.getOrCreateHostId()}"
        refreshUpdateButton()

        btnUpdateNow.setOnClickListener {
            val url = config.pendingUpdateUrl
            if (url.isNotBlank()) {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            }
        }

        btnSend.setOnClickListener {
            saveFields()
            schedulePeriodicSync()
            triggerSyncUi()
        }

        btnSchedule.setOnClickListener {
            saveFields()
            schedulePeriodicSync()
            txtStatus.text = "Monitoramento automático ativado (a cada 15 min)."
        }

        btnNetScan.setOnClickListener {
            saveFields()
            btnNetScan.isEnabled = false
            txtStatus.text = "Escaneando rede Wi-Fi local (pode levar até 30s)..."
            thread {
                val result = LanScanner.scanAndReport(this, config)
                runOnUiThread {
                    btnNetScan.isEnabled = true
                    txtStatus.text = result.second
                }
            }
        }

        // Aplica configuracao automatica caso aberto via QR Code / link sonargrid://setup?...
        val deepLinkApplied = applySetupIntent(intent)

        // Envia heartbeat automaticamente ao abrir o app (reporta nova versao logo apos instalar)
        if (!deepLinkApplied && config.serverUrl.isNotBlank() && config.agentToken.isNotBlank()) {
            schedulePeriodicSync()
            triggerSyncUi()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applySetupIntent(intent)
    }

    private fun applySetupIntent(intent: Intent?): Boolean {
        val data = intent?.data ?: return false
        if (data.scheme != "sonargrid" || data.host != "setup") return false

        val server = data.getQueryParameter("server")?.trim().orEmpty()
        val token = data.getQueryParameter("token")?.trim().orEmpty()
        val group = data.getQueryParameter("group")?.trim().orEmpty()
        if (server.isBlank() && token.isBlank()) return false

        if (server.isNotBlank()) {
            config.serverUrl = server
            inpServer.setText(config.serverUrl)
        }
        if (token.isNotBlank()) {
            config.agentToken = token
            inpToken.setText(config.agentToken)
        }
        if (group.isNotBlank()) {
            config.groupName = group
            inpGroup.setText(config.groupName)
        }
        txtStatus.text = "Configuração aplicada automaticamente via link/QR Code!"
        if (config.serverUrl.isNotBlank() && config.agentToken.isNotBlank()) {
            schedulePeriodicSync()
            triggerSyncUi()
        }
        return true
    }

    private fun triggerSyncUi() {
        btnSend.isEnabled = false
        txtStatus.text = "Sincronizando v${InventoryCollector.AGENT_VERSION} com o console..."
        thread {
            val result = HeartbeatWorker.sendHeartbeatNow(this, config)
            runOnUiThread {
                btnSend.isEnabled = true
                txtStatus.text = result.second
                refreshUpdateButton()
            }
        }
    }

    private fun refreshUpdateButton() {
        val pendingVer = config.pendingUpdateVersion
        val pendingUrl = config.pendingUpdateUrl
        if (HeartbeatWorker.isNewerVersion(pendingVer, InventoryCollector.AGENT_VERSION) && pendingUrl.isNotBlank()) {
            btnUpdateNow.text = "Baixar e Instalar Atualização (v$pendingVer)"
            btnUpdateNow.visibility = View.VISIBLE
        } else {
            btnUpdateNow.visibility = View.GONE
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    1001
                )
            }
        }
    }

    private fun saveFields() {
        config.serverUrl = inpServer.text.toString()
        config.agentToken = inpToken.text.toString()
        config.groupName = inpGroup.text.toString()
    }

    private fun schedulePeriodicSync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val req = PeriodicWorkRequestBuilder<HeartbeatWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()

        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "sonargrid_heartbeat",
            ExistingPeriodicWorkPolicy.UPDATE,
            req
        )
    }
}
