import Foundation
import Capacitor
import CryptoKit
import SwiftUI
#if canImport(AlarmKit)
import AlarmKit
#endif

/// Explicit "alarm" mode for Fyrway reminders.
/// iOS 26+: AlarmKit (system alarm UI that breaks through silent mode / Focus once the user authorises it).
/// Older iOS: every method reports `fallback`, and the JS layer schedules a time-sensitive local
/// notification instead (clearly labelled in Settings → Reminders).
@objc(FyrwayAlarmPlugin)
public class FyrwayAlarmPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FyrwayAlarmPlugin"
    public let jsName = "FyrwayAlarm"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "availability", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise)
    ]

    /// Deterministic UUID for a JS id (so cancel works across launches without a lookup table).
    static func alarmUUID(_ id: String) -> UUID {
        let d = Array(SHA256.hash(data: Data(("fyrway-alarm:" + id).utf8)))
        var b = Array(d[0..<16])
        b[6] = (b[6] & 0x0F) | 0x50 // version 5-style
        b[8] = (b[8] & 0x3F) | 0x80 // RFC 4122 variant
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
    }

    static func validId(_ s: String?) -> String? {
        guard let s = s, !s.isEmpty, s.count <= 200 else { return nil }
        return s
    }

    @objc func availability(_ call: CAPPluginCall) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            call.resolve(["available": true, "mode": "alarmkit", "authorization": Self.stateName(AlarmManager.shared.authorizationState)])
            return
        }
        #endif
        call.resolve(["available": false, "mode": "fallback", "authorization": "unsupported",
                      "reason": "AlarmKit requires iOS 26 or later"])
    }

    @objc func requestAuthorization(_ call: CAPPluginCall) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                do {
                    let s = try await AlarmManager.shared.requestAuthorization()
                    call.resolve(["authorization": Self.stateName(s)])
                } catch {
                    call.reject("AlarmKit authorization failed: \(error.localizedDescription)")
                }
            }
            return
        }
        #endif
        call.resolve(["authorization": "unsupported", "fallback": true])
    }

    @objc func schedule(_ call: CAPPluginCall) {
        guard let id = Self.validId(call.getString("id")) else { return call.reject("invalid id") }
        guard let atString = call.getString("at"), let at = Self.parseDate(atString) else { return call.reject("invalid at") }
        let title = String((call.getString("title") ?? "Fyrway reminder").prefix(120))
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            guard AlarmManager.shared.authorizationState == .authorized else {
                call.resolve(["scheduled": false, "fallback": true, "reason": "not authorized"])
                return
            }
            if at.timeIntervalSinceNow <= 0 {
                call.resolve(["scheduled": false, "fallback": false, "reason": "in the past"])
                return
            }
            Task {
                do {
                    let config = Self.configuration(title: title, at: at)
                    _ = try await AlarmManager.shared.schedule(id: Self.alarmUUID(id), configuration: config)
                    call.resolve(["scheduled": true, "fallback": false, "alarmId": Self.alarmUUID(id).uuidString])
                } catch {
                    call.resolve(["scheduled": false, "fallback": true, "reason": error.localizedDescription])
                }
            }
            return
        }
        #endif
        call.resolve(["scheduled": false, "fallback": true, "reason": "AlarmKit requires iOS 26 or later"])
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = Self.validId(call.getString("id")) else { return call.reject("invalid id") }
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            try? AlarmManager.shared.cancel(id: Self.alarmUUID(id))
            call.resolve(["cancelled": true])
            return
        }
        #endif
        call.resolve(["cancelled": false, "fallback": true])
    }

    @objc func list(_ call: CAPPluginCall) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            let ids = ((try? AlarmManager.shared.alarms) ?? []).map { $0.id.uuidString }
            call.resolve(["alarms": ids])
            return
        }
        #endif
        call.resolve(["alarms": [], "fallback": true])
    }

    static func parseDate(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    #if canImport(AlarmKit)
    @available(iOS 26.0, *)
    static func stateName(_ s: AlarmManager.AuthorizationState) -> String {
        switch s {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .notDetermined: return "prompt"
        @unknown default: return "unknown"
        }
    }

    @available(iOS 26.0, *)
    static func configuration(title: String, at: Date) -> AlarmManager.AlarmConfiguration<FyrwayAlarmMetadata> {
        let resource = LocalizedStringResource(stringLiteral: title)
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = AlarmPresentation.Alert(title: resource)
        } else {
            alert = AlarmPresentation.Alert(
                title: resource,
                stopButton: AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.circle"))
        }
        let attributes = AlarmAttributes<FyrwayAlarmMetadata>(
            presentation: AlarmPresentation(alert: alert),
            metadata: FyrwayAlarmMetadata(),
            tintColor: Color(red: 1.0, green: 0.459, blue: 0.373)) // Ember #FF755F
        return .alarm(schedule: .fixed(at), attributes: attributes)
    }
    #endif
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
nonisolated struct FyrwayAlarmMetadata: AlarmMetadata {}
#endif
