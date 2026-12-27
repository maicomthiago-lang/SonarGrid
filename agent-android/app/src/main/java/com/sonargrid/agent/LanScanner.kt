package com.sonargrid.agent

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object LanScanner {
    private val SCAN_PORTS = intArrayOf(22, 80, 135, 443, 445, 554, 631, 3389, 8080, 9100)

    private fun isPrivateRfc1918(ip: String): Boolean {
        val parts = ip.split(".").mapNotNull { it.toIntOrNull() }
        if (parts.size != 4) return false
        val a = parts[0]
        val b = parts[1]
        return (a == 10) || (a == 172 && b in 16..31) || (a == 192 && b == 168)
    }

    private fun detectLocalPrivateIpv4(): String? {
        return try {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return null
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (iface.isLoopback || !iface.isUp) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (isPrivateRfc1918(ip)) return ip
                    }
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun guessDeviceType(ports: List<Int>): String {
        return when {
            ports.contains(9100) || ports.contains(631) -> "Impressora"
            ports.contains(554) -> "Câmera / DVR"
            ports.contains(135) || ports.contains(445) || ports.contains(3389) -> "Windows"
            ports.contains(22) -> "Linux / Servidor"
            ports.contains(80) || ports.contains(443) || ports.contains(8080) -> "Dispositivo Web"
            else -> "Dispositivo Rede"
        }
    }

    private fun probeHost(ip: String): JSONObject? {
        val openPorts = ArrayList<Int>()
        var minLatency: Long? = null
        for (port in SCAN_PORTS) {
            val t0 = System.currentTimeMillis()
            try {
                Socket().use { sock ->
                    sock.connect(InetSocketAddress(ip, port), 180)
                }
                val dt = System.currentTimeMillis() - t0
                if (minLatency == null || dt < minLatency) minLatency = dt
                openPorts.add(port)
            } catch (_: Exception) {
            }
        }
        val reachable = if (openPorts.isEmpty()) {
            try {
                val t0 = System.currentTimeMillis()
                val ok = InetAddress.getByName(ip).isReachable(220)
                if (ok) minLatency = System.currentTimeMillis() - t0
                ok
            } catch (_: Exception) {
                false
            }
        } else {
            true
        }
        if (!reachable) return null

        val hostname = try {
            val h = InetAddress.getByName(ip).canonicalHostName
            if (h == ip) "" else h
        } catch (_: Exception) {
            ""
        }

        val portsArr = JSONArray()
        for (p in openPorts) portsArr.put(p)

        return JSONObject().apply {
            put("ip_address", ip)
            put("hostname", hostname)
            put("mac_address", "")
            put("vendor", "")
            put("model", "")
            put("serial_number", "")
            put("device_type", guessDeviceType(openPorts))
            put("http_title", "")
            put("is_alive", true)
            put("open_ports", portsArr)
            if (minLatency != null) put("latency_ms", minLatency.toDouble())
        }
    }

    fun scanAndReport(
        context: Context,
        config: AgentConfig,
        targetSubnet: String = "",
        scanRequestId: String = ""
    ): Pair<Boolean, String> {
        val serverUrl = config.serverUrl
        val token = config.agentToken
        if (serverUrl.isBlank() || token.isBlank()) {
            return Pair(false, "Informe a URL do servidor e o Token antes do Net Scan.")
        }
        val localIp = detectLocalPrivateIpv4()
            ?: return Pair(false, "Conecte-se a uma rede Wi-Fi privada para executar o Net Scan.")

        val prefix = if (targetSubnet.isNotBlank() && targetSubnet.contains(".")) {
            val base = targetSubnet.substringBefore("/").trim()
            if (isPrivateRfc1918(base)) base.substringBeforeLast(".") else localIp.substringBeforeLast(".")
        } else {
            localIp.substringBeforeLast(".")
        }
        val subnet = "$prefix.0/24"
        val pool = Executors.newFixedThreadPool(32)
        val found = java.util.Collections.synchronizedList(ArrayList<JSONObject>())

        try {
            for (i in 1..254) {
                val target = "$prefix.$i"
                pool.submit {
                    probeHost(target)?.let { found.add(it) }
                }
            }
            pool.shutdown()
            pool.awaitTermination(45, TimeUnit.SECONDS)
        } catch (_: Exception) {
            pool.shutdownNow()
        }

        return try {
            val devicesArr = JSONArray()
            synchronized(found) {
                for (item in found) devicesArr.put(item)
            }
            val body = JSONObject().apply {
                put("host_id", config.getOrCreateHostId())
                put("subnet", subnet)
                put("devices", devicesArr)
                if (scanRequestId.isNotBlank()) put("scan_request_id", scanRequestId)
            }
            val url = URL("$serverUrl/api/agent/discovery")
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
                writer.write(body.toString())
                writer.flush()
            }
            val code = conn.responseCode
            conn.disconnect()

            if (code in 200..299) {
                val msg = "Net Scan concluído em $subnet: ${found.size} dispositivo(s) enviado(s)."
                config.lastStatus = msg
                Pair(true, msg)
            } else {
                val msg = "Net Scan encontrou ${found.size}, mas falhou ao enviar (erro $code)."
                config.lastStatus = msg
                Pair(false, msg)
            }
        } catch (e: Exception) {
            val msg = "Erro ao enviar Net Scan: ${e.message ?: e.javaClass.simpleName}"
            config.lastStatus = msg
            Pair(false, msg)
        }
    }
}
