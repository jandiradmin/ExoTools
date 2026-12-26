package top.exokey.exotools

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Uri
import android.net.wifi.ScanResult
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.view.WindowInsetsCompat
import java.io.ByteArrayOutputStream
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var web: WebView? = null
  /** On while the menu is open: Back closes it instead of leaving the app. */
  private val closeMenu = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      web?.evaluateJavascript("window.dispatchEvent(new Event('exotools:back'))", null)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Edge to edge, the page is not resized for the keyboard: make room, or it covers the chat's message box.
    ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { view, insets ->
      view.setPadding(0, 0, 0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
      insets
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    web = webView
    webView.addJavascriptInterface(Screen(), "ExoScreen")
    // The left edge opens the menu. Android gives an app at most 200 dp of it, the rest stays the Back gesture.
    if (Build.VERSION.SDK_INT >= 29) webView.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
      val dp = v.resources.displayMetrics.density
      val mid = v.height / 2
      v.systemGestureExclusionRects = listOf(Rect(0, mid - (100 * dp).toInt(), (40 * dp).toInt(), mid + (100 * dp).toInt()))
    }
  }

  /** window.ExoScreen.keepOn(true): the screen stays on while a long scan is running. */
  inner class Screen {
    @JavascriptInterface
    fun keepOn(on: Boolean) = runOnUiThread {
      val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      if (on) window.addFlags(flag) else window.clearFlags(flag)
    }

    /** window.ExoScreen.menu(true): the menu is open. */
    @JavascriptInterface
    fun menu(open: Boolean) = runOnUiThread {
      closeMenu.remove()
      closeMenu.isEnabled = open
      if (open) onBackPressedDispatcher.addCallback(this@MainActivity, closeMenu)
    }

    /** window.ExoScreen.dnsServers(): the phone's DNS servers, comma separated (Android has no resolv.conf). */
    @JavascriptInterface
    fun dnsServers(): String {
      val cm = getSystemService(ConnectivityManager::class.java)
      val all = cm.getLinkProperties(cm.activeNetwork)?.dnsServers ?: return ""
      return all.filter { !it.isLinkLocalAddress }.mapNotNull { it.hostAddress }.joinToString(",")
    }

    /** window.ExoScreen.localNetwork(): ask for the local network permission (exists since Android 17). */
    @JavascriptInterface
    fun localNetwork() = runOnUiThread {
      if (Build.VERSION.SDK_INT >= 37) requestPermissions(arrayOf("android.permission.ACCESS_LOCAL_NETWORK"), 1)
    }

    /** window.ExoScreen.wifi(): the Wi-Fi networks around as JSON; read by wifi_decode in wifi.rs. */
    @JavascriptInterface
    @Suppress("DEPRECATION")
    fun wifi(): String {
      val out = JSONObject()
      try {
        val wm = applicationContext.getSystemService(WifiManager::class.java) ?: return out.put("error", "off").toString()
        out.put("names", wifiAccess())
        if (!wm.isWifiEnabled) return out.put("error", "off").toString()
        val bands = JSONArray().put(2)
        if (wm.is5GHzBandSupported) bands.put(5)
        if (Build.VERSION.SDK_INT >= 30 && wm.is6GHzBandSupported) bands.put(6)
        out.put("bands", bands)
        if (wifiAccess() != "granted") return out.toString()
        // Android allows an app four scans in two minutes. In between it returns the last list.
        val now = SystemClock.elapsedRealtime()
        if (lastScan == 0L || now - lastScan >= 31_000) {
          lastScan = now
          wm.startScan()
        }
        val list = JSONArray()
        var newest = 0L
        for (r in wm.scanResults) {
          newest = maxOf(newest, r.timestamp / 1000)
          list.put(JSONObject()
            .put("ssid", r.SSID ?: "").put("bssid", r.BSSID ?: "").put("freq", r.frequency).put("rssi", r.level)
            .put("width", when (r.channelWidth) {
              ScanResult.CHANNEL_WIDTH_40MHZ -> 40
              ScanResult.CHANNEL_WIDTH_80MHZ, ScanResult.CHANNEL_WIDTH_80MHZ_PLUS_MHZ -> 80
              ScanResult.CHANNEL_WIDTH_160MHZ -> 160
              5 -> 320 // CHANNEL_WIDTH_320MHZ, Android 13
              else -> 20
            })
            // For 160 MHz the second centre is the one of the whole range.
            .put("center", if (r.channelWidth == ScanResult.CHANNEL_WIDTH_160MHZ && r.centerFreq1 > 0) r.centerFreq1 else r.centerFreq0)
            .put("caps", r.capabilities ?: "").put("ie", elements(r)))
        }
        out.put("list", list).put("ageMs", if (newest > 0) maxOf(0L, now - newest) else 0L)
        val c = wm.connectionInfo
        if (c != null && c.networkId != -1 && c.bssid != null) out.put("current", JSONObject()
          .put("ssid", c.ssid?.removeSurrounding("\"") ?: "").put("bssid", c.bssid.lowercase()).put("rssi", c.rssi).put("rate", c.linkSpeed))
      } catch (e: Exception) {
        out.put("error", e.message ?: e.toString())
      }
      return out.toString()
    }

    /** window.ExoScreen.wifiNow(): the network the phone is on, without a scan; "null" when there is none. */
    @JavascriptInterface
    @Suppress("DEPRECATION")
    fun wifiNow(): String {
      val c = applicationContext.getSystemService(WifiManager::class.java)?.connectionInfo ?: return "null"
      val f = c.frequency
      if (c.networkId == -1 && c.linkSpeed <= 0 || f <= 0 || c.rssi <= -127) return "null"
      val (band, channel) = when {
        f == 2484 -> 2 to 14
        f < 3000 -> 2 to (f - 2407) / 5
        f == 5935 -> 6 to 2
        f < 5950 -> 5 to (f - 5000) / 5
        else -> 6 to (f - 5950) / 5
      }
      // Without the location permission Android gives these stand-ins.
      val ssid = c.ssid?.removeSurrounding("\"")?.takeIf { it != "<unknown ssid>" }
      val bssid = c.bssid?.lowercase()?.takeIf { it != "02:00:00:00:00:00" }
      return JSONObject().put("ssid", ssid ?: JSONObject.NULL).put("bssid", bssid ?: JSONObject.NULL).put("band", band)
        .put("channel", channel).put("width", 0).put("rssi", c.rssi).put("noise", 0).put("rateMbps", c.linkSpeed).toString()
    }

    /** The beacon's elements as they were on the air, base64 (since Android 11). */
    private fun elements(r: ScanResult): String {
      if (Build.VERSION.SDK_INT < 30) return ""
      val raw = ByteArrayOutputStream()
      for (e in r.informationElements) {
        val body = e.bytes
        val data = ByteArray(body.remaining()).also { body.get(it) }
        val ext = e.id == 255
        val size = data.size + if (ext) 1 else 0
        if (size > 255) continue
        raw.write(e.id)
        raw.write(size)
        if (ext) raw.write(e.idExt)
        raw.write(data, 0, data.size)
      }
      return Base64.encodeToString(raw.toByteArray(), Base64.NO_WRAP)
    }

    /** window.ExoScreen.wifiAsk(): the location permission, without which Android hides the networks. */
    @JavascriptInterface
    fun wifiAsk() = runOnUiThread {
      getPreferences(MODE_PRIVATE).edit().putBoolean("wifiAsked", true).apply()
      requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 2)
    }

    /** window.ExoScreen.wifiSettings(): where the permission, or location itself, is turned on. */
    @JavascriptInterface
    fun wifiSettings() = runOnUiThread {
      startActivity(
        if (wifiAccess() == "off") Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
        else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))
      )
    }
  }

  private var lastScan = 0L

  /** "granted", "ask", "denied" (only the settings help) or "off" (location is off for the whole phone). */
  private fun wifiAccess(): String {
    val fine = Manifest.permission.ACCESS_FINE_LOCATION
    if (checkSelfPermission(fine) != PackageManager.PERMISSION_GRANTED) {
      val asked = getPreferences(MODE_PRIVATE).getBoolean("wifiAsked", false)
      return if (asked && !shouldShowRequestPermissionRationale(fine)) "denied" else "ask"
    }
    return if (LocationManagerCompat.isLocationEnabled(getSystemService(LocationManager::class.java))) "granted" else "off"
  }
}
