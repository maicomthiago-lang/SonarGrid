package com.sonargrid.agent

import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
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
    private lateinit var btnSend: Button
    private lateinit var btnSchedule: Button
    private lateinit var btnNetScan: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        config = AgentConfig(this)

        inpServer = findViewById(R.id.inp_server_url)
        inpToken = findViewById(R.id.inp_agent_token)
        inpGroup = findViewById(R.id.inp_group_name)
        txtStatus = findViewById(R.id.txt_status)
        txtDevice = findViewById(R.id.txt_device_info)
        btnSend = findViewById(R.id.btn_send_now)
        btnSchedule = findViewById(R.id.btn_schedule)
        btnNetScan = findViewById(R.id.btn_net_scan)

        inpServer.setText(config.serverUrl)
        inpToken.setText(config.agentToken)
        inpGroup.setText(config.groupName)
        txtStatus.text = config.lastStatus
        txtDevice.text = "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}\nID: ${config.getOrCreateHostId()}"

        btnSend.setOnClickListener {
            saveFields()
            btnSend.isEnabled = false
            txtStatus.text = "Coletando e enviando inventário..."
            thread {
                val result = HeartbeatWorker.sendHeartbeatNow(this, config)
                runOnUiThread {
                    btnSend.isEnabled = true
                    txtStatus.text = result.second
                }
            }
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
