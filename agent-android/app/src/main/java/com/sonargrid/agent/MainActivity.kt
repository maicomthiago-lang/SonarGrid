package com.sonargrid.agent

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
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

    @Volatile
    private var isDownloadingUpdate = false
    private var awaitingInstallPermission = false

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
            startInAppUpdate()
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

        val deepLinkApplied = applySetupIntent(intent)
        val autoUpdateClicked = intent?.getBooleanExtra(HeartbeatWorker.EXTRA_AUTO_START_UPDATE, false) == true

        if (autoUpdateClicked) {
            intent?.removeExtra(HeartbeatWorker.EXTRA_AUTO_START_UPDATE)
            startInAppUpdate()
        } else if (!deepLinkApplied && config.serverUrl.isNotBlank() && config.agentToken.isNotBlank()) {
            schedulePeriodicSync()
            triggerSyncUi()
        }
    }

    override fun onResume() {
        super.onResume()
        refreshUpdateButton()
        if (awaitingInstallPermission && ApkUpdater.canInstallPackages(this)) {
            awaitingInstallPermission = false
            startInAppUpdate()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applySetupIntent(intent)
        if (intent.getBooleanExtra(HeartbeatWorker.EXTRA_AUTO_START_UPDATE, false)) {
            intent.removeExtra(HeartbeatWorker.EXTRA_AUTO_START_UPDATE)
            startInAppUpdate()
        }
    }

    private fun startInAppUpdate() {
        if (isDownloadingUpdate) return
        val ver = config.pendingUpdateVersion
        val url = config.pendingUpdateUrl
        val sha = config.pendingUpdateSha256
        if (url.isBlank() || !HeartbeatWorker.isNewerVersion(ver, InventoryCollector.AGENT_VERSION)) {
            refreshUpdateButton()
            return
        }

        if (!ApkUpdater.canInstallPackages(this)) {
            awaitingInstallPermission = true
            txtStatus.text = "Ative 'Permitir desta fonte' na tela que abriu e volte para instalar a atualização v$ver sem desinstalar."
            ApkUpdater.openUnknownSourcesSettings(this)
            return
        }

        isDownloadingUpdate = true
        btnUpdateNow.isEnabled = false
        btnUpdateNow.text = "Baixando v$ver..."
        txtStatus.text = "Iniciando download da atualização v$ver..."

        thread {
            val result = ApkUpdater.downloadAndLaunchInstall(
                context = this,
                apkUrl = url,
                version = ver,
                expectedSha256 = sha,
                onProgress = { progressMsg ->
                    runOnUiThread {
                        txtStatus.text = progressMsg
                    }
                }
            )
            runOnUiThread {
                isDownloadingUpdate = false
                btnUpdateNow.isEnabled = true
                txtStatus.text = result.second
                refreshUpdateButton()
            }
        }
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
        if (isDownloadingUpdate) return
        val pendingVer = config.pendingUpdateVersion
        val pendingUrl = config.pendingUpdateUrl
        if (HeartbeatWorker.isNewerVersion(pendingVer, InventoryCollector.AGENT_VERSION) && pendingUrl.isNotBlank()) {
            btnUpdateNow.text = "Atualizar Agora sem Desinstalar (v$pendingVer)"
            btnUpdateNow.visibility = View.VISIBLE
        } else {
            btnUpdateNow.visibility = View.GONE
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

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    1001
                )
            }
        }
    }
}
