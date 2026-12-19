package top.exokey.exotools

import android.graphics.Rect
import android.net.ConnectivityManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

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
  }
}
