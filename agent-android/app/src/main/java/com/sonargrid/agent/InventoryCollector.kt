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
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object InventoryCollector {
    const val AGENT_VERSION = "3.4.10-android"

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

        val cpuCores = Runtime.getRuntime().availableProcessors()
        val cpuMetrics = readCpuMetrics(cpuCores)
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
            if (cpuMetrics.freqMhz != null) put("cpu_mhz", round1(cpuMetrics.freqMhz))
            if (cpuMetrics.tempC != null) put("cpu_temp_c", round1(cpuMetrics.tempC))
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
            put("cpu_cores", cpuCores)
            put("cpu_pct", round1(cpuMetrics.pct))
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
                    put("cpu_source", cpuMetrics.source)
                    if (cpuMetrics.freqMhz != null) put("cpu_mhz", round1(cpuMetrics.freqMhz))
                    if (cpuMetrics.tempC != null) put("cpu_temp_c", round1(cpuMetrics.tempC))
                }
            )
        }
    }

    private data class CpuMetrics(
        val pct: Double,
        val source: String,
        val freqMhz: Double? = null,
        val tempC: Double? = null,
    )

    private fun readCpuMetrics(cpuCores: Int): CpuMetrics {
        val avgFreq = readCpuAvgFreqMhz()
        val tempC = readCpuTempC()

        // 1) /proc/stat delta (funciona em dispositivos/ROMs que permitem leitura)
        readProcStatCpuPct()?.let { pct ->
            return CpuMetrics(pct = pct, source = "proc_stat", freqMhz = avgFreq, tempC = tempC)
        }

        // 2) /proc/loadavg normalizado pelo número de núcleos
        readLoadAvgCpuPct(cpuCores)?.let { pct ->
            return CpuMetrics(pct = pct, source = "loadavg", freqMhz = avgFreq, tempC = tempC)
        }

        // 3) Razão de frequência atual/máxima via sysfs cpufreq (funciona sem root no Android 8–16)
        readCpuFreqRatioPct(cpuCores)?.let { pct ->
            return CpuMetrics(pct = pct, source = "cpufreq", freqMhz = avgFreq, tempC = tempC)
        }

        return CpuMetrics(pct = 0.0, source = "unavailable", freqMhz = avgFreq, tempC = tempC)
    }

    private fun readProcStatSnapshot(): Pair<Long, Long>? {
        return try {
            val line = File("/proc/stat").bufferedReader().use { it.readLine() } ?: return null
            if (!line.startsWith("cpu ")) return null
            val parts = line.trim().split(Regex("\\s+")).drop(1).mapNotNull { it.toLongOrNull() }
            if (parts.size < 4) return null
            val idle = parts[3] + (parts.getOrNull(4) ?: 0L)
            val total = parts.sum()
            Pair(total, idle)
        } catch (_: Exception) {
            null
        }
    }

    private fun readProcStatCpuPct(): Double? {
        val first = readProcStatSnapshot() ?: return null
        try {
            Thread.sleep(300)
        } catch (_: InterruptedException) {
            return null
        }
        val second = readProcStatSnapshot() ?: return null
        val totalDiff = second.first - first.first
        val idleDiff = second.second - first.second
        if (totalDiff <= 0L) return null
        val usage = ((totalDiff - idleDiff).toDouble() / totalDiff.toDouble()) * 100.0
        return usage.coerceIn(0.0, 100.0)
    }

    private fun readLoadAvgCpuPct(cpuCores: Int): Double? {
        return try {
            val text = File("/proc/loadavg").readText().trim()
            val load1 = text.split(Regex("\\s+")).firstOrNull()?.toDoubleOrNull() ?: return null
            val cores = cpuCores.coerceAtLeast(1).toDouble()
            ((load1 / cores) * 100.0).coerceIn(0.0, 100.0)
        } catch (_: Exception) {
            null
        }
    }

    private fun readLongFile(path: String): Long? {
        return try {
            File(path).readText().trim().toLongOrNull()
        } catch (_: Exception) {
            null
        }
    }

    private fun readCpuFreqRatioPct(cpuCores: Int): Double? {
        var totalRatio = 0.0
        var count = 0
        for (i in 0 until cpuCores.coerceAtLeast(1)) {
            val base = "/sys/devices/system/cpu/cpu$i/cpufreq"
            val cur = readLongFile("$base/scaling_cur_freq") ?: continue
            val max = readLongFile("$base/cpuinfo_max_freq")
                ?: readLongFile("$base/scaling_max_freq")
                ?: continue
            if (max <= 0L || cur < 0L) continue
            val min = readLongFile("$base/cpuinfo_min_freq")
                ?: readLongFile("$base/scaling_min_freq")
                ?: 0L
            val ratio = if (max > min) {
                ((cur - min).toDouble() / (max - min).toDouble()) * 100.0
            } else {
                (cur.toDouble() / max.toDouble()) * 100.0
            }
            totalRatio += ratio.coerceIn(0.0, 100.0)
            count++
        }
        return if (count > 0) (totalRatio / count).coerceIn(0.0, 100.0) else null
    }

    private fun readCpuAvgFreqMhz(): Double? {
        var sumKhz = 0.0
        var count = 0
        val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)
        for (i in 0 until cores) {
            val cur = readLongFile("/sys/devices/system/cpu/cpu$i/cpufreq/scaling_cur_freq") ?: continue
            if (cur > 0L) {
                sumKhz += cur.toDouble()
                count++
            }
        }
        return if (count > 0) (sumKhz / count) / 1000.0 else null
    }

    private fun readCpuTempC(): Double? {
        return try {
            val thermalDir = File("/sys/class/thermal")
            val zones = thermalDir.listFiles { f -> f.name.startsWith("thermal_zone") } ?: return null
            for (zone in zones) {
                val type = try {
                    File(zone, "type").readText().trim().lowercase(Locale.ROOT)
                } catch (_: Exception) {
                    continue
                }
                if (type.contains("cpu") || type.contains("soc") || type.contains("ap")) {
                    val raw = readLongFile(File(zone, "temp").absolutePath) ?: continue
                    val tempC = if (raw > 1000L) raw / 1000.0 else raw.toDouble()
                    if (tempC in 5.0..125.0) return tempC
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun round1(v: Double): Double = kotlin.math.round(v * 10.0) / 10.0
    private fun round2(v: Double): Double = kotlin.math.round(v * 100.0) / 100.0
}
