import UIKit
import Capacitor

/// Registers Fyrway's in-app (App target) Capacitor plugins.
class FyrwayBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(FyrwayAlarmPlugin())
        bridge?.registerPluginInstance(FyrwaySecureStoragePlugin())
    }
}
