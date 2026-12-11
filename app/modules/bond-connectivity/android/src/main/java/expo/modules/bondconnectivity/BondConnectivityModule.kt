package expo.modules.bondconnectivity

import android.net.ConnectivityManager
import android.net.Network
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class BondConnectivityModule : Module() {
  private val connectivity
    get() = appContext.reactContext?.getSystemService(ConnectivityManager::class.java)

  private var observing: ConnectivityManager? = null
  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = sendEvent("onConnectionChanged")
    override fun onLost(network: Network) = sendEvent("onConnectionChanged")
  }

  private fun stopObserving() {
    observing?.unregisterNetworkCallback(callback)
    observing = null
  }

  override fun definition() = ModuleDefinition {
    Name("BondConnectivity")
    Events("onConnectionChanged")

    // Wi-Fi can still be connected in airplane mode. Check the default network instead.
    Function("isOffline") { connectivity?.let { it.activeNetwork == null } }

    OnStartObserving("onConnectionChanged") {
      val manager = connectivity ?: return@OnStartObserving
      manager.registerDefaultNetworkCallback(callback)
      observing = manager
    }
    OnStopObserving("onConnectionChanged") { stopObserving() }
    OnDestroy { stopObserving() }
  }
}
