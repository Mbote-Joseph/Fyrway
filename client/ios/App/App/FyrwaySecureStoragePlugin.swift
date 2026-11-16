import Foundation
import Capacitor
import Security

/// Credentials storage in the iOS Keychain (generic password items, this device only,
/// available after first unlock so background sync can read the token).
@objc(FyrwaySecureStoragePlugin)
public class FyrwaySecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FyrwaySecureStoragePlugin"
    public let jsName = "FyrwaySecureStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    private let service = "app.fyrway.mobile.secure"
    private static let keyPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9._:-]{1,128}$")

    private func validKey(_ call: CAPPluginCall) -> String? {
        guard let k = call.getString("key"),
              Self.keyPattern.firstMatch(in: k, range: NSRange(k.startIndex..., in: k)) != nil else {
            call.reject("invalid key")
            return nil
        }
        return k
    }

    private func baseQuery(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: key]
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = validKey(call) else { return }
        var q = baseQuery(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecSuccess, let data = out as? Data, let s = String(data: data, encoding: .utf8) {
            call.resolve(["value": s])
        } else if status == errSecItemNotFound {
            call.resolve(["value": NSNull()])
        } else {
            call.reject("Keychain read failed (\(status))")
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = validKey(call) else { return }
        guard let value = call.getString("value"), value.utf8.count <= 64 * 1024 else { return call.reject("invalid value") }
        let data = Data(value.utf8)
        let q = baseQuery(key)
        let update: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(q as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var add = q
            add.merge(update) { $1 }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        status == errSecSuccess ? call.resolve() : call.reject("Keychain write failed (\(status))")
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = validKey(call) else { return }
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        (status == errSecSuccess || status == errSecItemNotFound) ? call.resolve() : call.reject("Keychain delete failed (\(status))")
    }
}
