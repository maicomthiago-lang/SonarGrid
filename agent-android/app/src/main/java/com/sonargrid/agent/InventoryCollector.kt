package com.sonargrid.agent

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object InventoryCollector {
    const val AGENT_VERSION = "3.1.0-android"

    fun collectHeartbeatPayload(context: Context, config: AgentConfig): JSONObject {
        val hostId = config.getOrCreateHostId()
        val nowSec = System.currentTimeMillis() / 1000.0
        val uptimeSec = SystemClock.elapsedRealtime() / 1000.0
        val bootTimeSec = nowSec - uptimeSec

        // Memória RAM
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val memInfo = ActivityManager.MemoryInfo()
        am.getMemoryInfo(memInfo)
        val ramTotalMb = memInfo.totalMem / (1024.0 * 1024.0)
        val ramAvailMb = memInfo.availMem / (1024.0 * 1024.0)
        val ramUsedMb = (ramTotalMb - ramAvailMb).coerceAtLeast(0.0)
        val ramPct = if (ramTotalMb > 0) (ramUsedMb / ramTotalMb) * 100.0 else 0.0

        // Armazenamento interno
        val stat = StatFs(Environment.getDataDirectory().path)
        val diskTotalGb = stat.totalBytes / (1024.0 * 1024.0 * 1024.0)
        val diskFreeGb = stat.availableBytes / (1024.0 * 1024.0 * 1024.0)
        val diskUsedGb = (diskTotalGb - diskFreeGb).coerceAtLeast(0.0)
        val diskPct = if (diskTotalGb > 0) (diskUsedGb / diskTotalGb) * 100.0 else 0.0

        // Bateria
        val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val batLevel = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val batScale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val batPct = if (batLevel >= 0 && batScale > 0) (batLevel * 100) / batScale else -1
        val batStatusCode = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val batStatus = when (batStatusCode) {
            BatteryManager.BATTERY_STATUS_CHARGING -> "CHARGING"
            BatteryManager.BATTERY_STATUS_FULL -> "FULL"
            BatteryManager.BATTERY_STATUS_DISCHARGING -> "DISCHARGING"
            else -> "UNKNOWN"
        }
        val batHealthCode = batteryIntent?.getIntExtra(BatteryManager.EXTRA_HEALTH, -1) ?: -1
        val batHealthPct = when (batHealthCode) {
            BatteryManager.BATTERY_HEALTH_GOOD -> 100
            BatteryManager.BATTERY_HEALTH_OVERHEAT, BatteryManager.BATTERY_HEALTH_DEAD -> 20
            else -> 80
        }
        val batteryStr = if (batPct >= 0) "$batStatus ($batPct%)" else ""

        // Interfaces de rede (IPv4)
        val interfacesArr = JSONArray()
        var primaryIp = ""
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (iface.isLoopback || !iface.isUp) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (primaryIp.isEmpty()) primaryIp = ip
                        interfacesArr.put(
                            JSONObject().apply {
                                put("name", iface.name)
                                put("ip", ip)
                                put("netmask", "")
                                put("mac", "")
                                put("is_up", iface.isUp)
                            }
                        )
                    }
                }
            }
        } catch (_: Exception) {
        }

        // Apps instalados (exclui apps puramente de sistema para manter a lista útil)
        val softwareArr = JSONArray()
        try {
            val pm = context.packageManager
            val dateFmt = SimpleDateFormat("dd/MM/yyyy", Locale.getDefault())
            val packages = pm.getInstalledPackages(0)
            for (pkg in packages) {
                val appInfo = pkg.applicationInfo ?: continue
                val isSystem = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
                if (isSystem) continue
                val label = pm.getApplicationLabel(appInfo).toString().trim()
                if (label.isEmpty()) continue
                val installDate = if (pkg.firstInstallTime > 0) dateFmt.format(Date(pkg.firstInstallTime)) else ""
                softwareArr.put(
                    JSONObject().apply {
                        put("name", label)
                        put("version", pkg.versionName ?: "")
                        put("publisher", pkg.packageName)
                        put("install_date", installDate)
                        put("source", "android")
                    }
                )
                if (softwareArr.length() >= 250) break
            }
        } catch (_: Exception) {
        }

        val disksArr = JSONArray().put(
            JSONObject().apply {
                put("device", "internal")
                put("mountpoint", "/data")
                put("fstype", "Android")
                put("type", "INTERNAL")
                put("bitlocker", "FBE")
                put("total_gb", round2(diskTotalGb))
                put("used_gb", round2(diskUsedGb))
                put("free_gb", round2(diskFreeGb))
                put("percent", round1(diskPct))
            }
        )

        val arch = Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a"
        val hostname = "${Build.MANUFACTURER}-${Build.MODEL}".replace(" ", "-")

        val inventory = JSONObject().apply {
            put("collected_at", nowSec)
            put("device_class", "MOBILE")
            put("boot_time", bootTimeSec)
            put("battery", batteryStr)
            put(
                "battery_info",
                JSONObject().apply {
                    put("status", batStatus)
                    put("percent", if (batPct >= 0) batPct else JSONObject.NULL)
                    put("manufacturer", Build.MANUFACTURER)
                    put("serial", "")
                    put("health_pct", batHealthPct)
                }
            )
            put("cpu_physical_count", 1)
            put("disks", disksArr)
            put("interfaces", interfacesArr)
            put("installed_software", softwareArr)
            put("running_services", JSONArray())
            put("processes", JSONArray())
        }

        return JSONObject().apply {
            put("host_id", hostId)
            put("hostname", hostname)
            put("ip_address", primaryIp)
            put("mac_address", "")
            put("os_name", "Android")
            put("os_version", "${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            put("arch", arch)
            put("cpu_model", Build.HARDWARE ?: Build.BOARD)
            put("cpu_cores", Runtime.getRuntime().availableProcessors())
            put("cpu_pct", 0.0)
            put("ram_total_mb", round1(ramTotalMb))
            put("ram_used_mb", round1(ramUsedMb))
            put("ram_pct", round1(ramPct))
            put("disk_total_gb", round2(diskTotalGb))
            put("disk_used_gb", round2(diskUsedGb))
            put("disk_pct", round1(diskPct))
            put("uptime_seconds", uptimeSec.toLong())
            put("agent_version", AGENT_VERSION)
            put("group_name", config.groupName)
            put("manufacturer", Build.MANUFACTURER)
            put("model", Build.MODEL)
            put("serial_number", "")
            put("software_count", softwareArr.length())
            put("inventory", inventory)
            put(
                "extra",
                JSONObject().apply {
                    put("security_patch", Build.VERSION.SECURITY_PATCH)
                    put("brand", Build.BRAND)
                    put("sdk_int", Build.VERSION.SDK_INT)
                }
            )
        }
    }

    private fun round1(v: Double): Double = kotlin.math.round(v * 10.0) / 10.0
    private fun round2(v: Double): Double = kotlin.math.round(v * 100.0) / 100.0
}
