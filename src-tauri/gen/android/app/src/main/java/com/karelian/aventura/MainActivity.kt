package com.karelian.aventura

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  // Written on the main thread, read by getInsets on the JavaBridge thread.
  @Volatile private var immersive = false
  private var lastSafeArea: Insets? = null

  private val backCallback = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      val wv = webView
      if (wv != null) {
        wv.evaluateJavascript("window.__aventuraBackHandler?.()", null)
      } else {
        isEnabled = false
        onBackPressedDispatcher.onBackPressed()
        isEnabled = true
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Honoured below API 30, where the window still resizes for the keyboard. From API 30
    // edge-to-edge ignores it and the margin set in onWebViewCreate does the same job.
    window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

    onBackPressedDispatcher.addCallback(this, backCallback)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    backCallback.isEnabled = true

    // Keep the WebView renderer alive when the app is backgrounded
    webView.setRendererPriorityPolicy(
      WebView.RENDERER_PRIORITY_IMPORTANT,
      false  // don't allow renderer to be reclaimed when not visible
    )

    // Expose the bridge so JS can start/stop the foreground service
    webView.addJavascriptInterface(AndroidBridgeInterface(), "AndroidBridge")

    // Edge-to-edge gives up the window resizing adjustResize would do, so the keyboard inset is
    // ours to spend. A bottom margin shortens the laid-out view, which is what shrinks the page's
    // layout viewport; padding would not. See docs/architecture/overview.md, "The soft keyboard".
    // Showing or hiding the system bars changes the safe area without resizing the WebView, and
    // the inset pull script in app.html listens on resize, so it is told when that changes.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val lp = view.layoutParams as? ViewGroup.MarginLayoutParams
      if (lp != null && lp.bottomMargin != ime) {
        lp.bottomMargin = ime
        view.layoutParams = lp
      }
      val safeArea = insets.getInsets(safeAreaTypes())
      if (safeArea != lastSafeArea) {
        lastSafeArea = safeArea
        webView.evaluateJavascript("window.dispatchEvent(new Event('resize'))", null)
      }
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }

  // The system can bring the bars back while the app is in the background.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && immersive) applyImmersive()
  }

  // Full screen gives the page the gesture strips too: an edge swipe there still brings the bars.
  private fun safeAreaTypes(): Int {
    val shown = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    return if (immersive) shown else shown or WindowInsetsCompat.Type.mandatorySystemGestures()
  }

  private fun applyImmersive() {
    val controller = WindowInsetsControllerCompat(window, window.decorView)
    if (immersive) {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  /**
   * JavaScript-callable bridge for controlling the generation foreground service.
   *
   * Methods are invoked from the WebView via `window.AndroidBridge.<method>()`.
   * Each method annotated with [@JavascriptInterface] runs on a WebView background
   * thread, so service start/stop calls are inherently async from the JS caller's
   * perspective.
   */
  inner class AndroidBridgeInterface {
    @JavascriptInterface
    fun startGenerationService() {
      val intent = Intent(this@MainActivity, GenerationForegroundService::class.java)
      ContextCompat.startForegroundService(this@MainActivity, intent)
    }

    @JavascriptInterface
    fun stopGenerationService() {
      val intent = Intent(this@MainActivity, GenerationForegroundService::class.java)
      stopService(intent)
    }

    /**
     * Hide the status and navigation bars (they come back with a swipe from the edge and
     * retract on their own), or show them again. Kept across focus changes.
     */
    @JavascriptInterface
    fun setImmersive(enabled: Boolean) {
      runOnUiThread {
        immersive = enabled
        applyImmersive()
      }
    }

    /**
     * Returns the current system-bar + display-cutout insets, plus the mandatory-gesture
     * strips outside full screen, as JSON (values in dp). Called from the inline pull script in src/app.html
     * to populate --sat/--sab/--sal/--sar, used as a fallback on devices where
     * env(safe-area-inset-*) misses system bars.
     */
    @JavascriptInterface
    fun getInsets(): String {
      val view = webView ?: return """{"top":0,"bottom":0,"left":0,"right":0}"""
      val raw = ViewCompat.getRootWindowInsets(view)
        ?: return """{"top":0,"bottom":0,"left":0,"right":0}"""
      val bars = raw.getInsets(safeAreaTypes())
      // The keyboard covers the navigation bar, and the view already ends at the keyboard.
      val ime = raw.getInsets(WindowInsetsCompat.Type.ime())
      val d = resources.displayMetrics.density
      val t = kotlin.math.ceil(bars.top / d).toInt()
      val b = kotlin.math.ceil(maxOf(bars.bottom - ime.bottom, 0) / d).toInt()
      val l = kotlin.math.ceil(bars.left / d).toInt()
      val r = kotlin.math.ceil(bars.right / d).toInt()
      return """{"top":$t,"bottom":$b,"left":$l,"right":$r}"""
    }

    /** Toggles IME_FLAG_NO_PERSONALIZED_LEARNING for future input connections. */
    @JavascriptInterface
    fun setIncognitoKeyboard(enabled: Boolean) {
      IncognitoIme.enabled = enabled
      val wv = webView ?: return
      wv.post {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        imm.restartInput(wv)
      }
    }
  }
}
