// FyrwayReminders — macOS helper that schedules Fyrway reminders with the OS
// (UNUserNotificationCenter) so they are delivered while Fyrway is quit and
// after the Mac wakes from sleep.
//
// Bundle id: app.fyrway.desktop.reminders  (LSUIElement, no Dock icon)
// Packaged at Fyrway.app/Contents/Helpers/FyrwayReminders.app
//
// CLI (stdout = one JSON document, exit 0 on success, 2 on usage error, 1 on failure):
//   FyrwayReminders authorize               request alert+sound+badge permission (first time shows the macOS prompt)
//   FyrwayReminders status                  authorization + settings
//   FyrwayReminders schedule <file> [--replace]
//                                          add/update requests from a JSON file ({"items":[...]} or [...]);
//                                          --replace also removes every other pending Fyrway request
//   FyrwayReminders cancel <osId>[,<osId>...] [<osId> ...]
//   FyrwayReminders list                    pending (not yet delivered) Fyrway requests
//   FyrwayReminders delivered               delivered notifications still in Notification Center
//   FyrwayReminders version
//
// Launched with no arguments (by LaunchServices when the user clicks / acts on a
// notification) it handles the response: click opens fyrway://open?path=...,
// Snooze reschedules +10 min, Dismiss is recorded. Responses are appended to
// ~/Library/Application Support/Fyrway/reminder-actions.jsonl, which the main
// app ingests on launch/activation.

import AppKit
import Foundation
import UserNotifications

let kPrefix = "fyrway."
let kCategory = "FYRWAY_REMINDER"
let kSnooze = "FYRWAY_SNOOZE"
let kDismissButton = "FYRWAY_DISMISS"
let kSnoozeSeconds: TimeInterval = 10 * 60
let kVersion = "1.0.0"

struct Item: Codable {
    var osId: Int
    var title: String
    var body: String
    var at: String
    var sound: Bool?
    var mode: String?
    var reminderId: String?
    var key: String?
    var deepLink: String?
}

struct ItemFile: Codable { var items: [Item] }

// MARK: - helpers

func emit(_ obj: Any, code: Int32 = 0) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
       let s = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
    }
    exit(code)
}

func fail(_ message: String, code: Int32 = 1) -> Never {
    emit(["ok": false, "error": message], code: code)
}

/// Spin the main run loop until `done()` or timeout (UN completion handlers run on a background queue).
func wait(timeout: TimeInterval = 30, _ done: () -> Bool) {
    let deadline = Date().addingTimeInterval(timeout)
    while !done() && Date() < deadline {
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
}

let iso: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()
let isoPlain: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
}()

func parseDate(_ s: String) -> Date? { iso.date(from: s) ?? isoPlain.date(from: s) }

func authStatusName(_ s: UNAuthorizationStatus) -> String {
    switch s {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .notDetermined: return "notDetermined"
    case .provisional: return "provisional"
    case .ephemeral: return "ephemeral"
    @unknown default: return "unknown"
    }
}

func settingName(_ s: UNNotificationSetting) -> String {
    switch s {
    case .enabled: return "enabled"
    case .disabled: return "disabled"
    case .notSupported: return "notSupported"
    @unknown default: return "unknown"
    }
}

func actionsFileURL() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Fyrway", isDirectory: true)
    try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    return base.appendingPathComponent("reminder-actions.jsonl")
}

func recordAction(_ obj: [String: Any]) {
    var o = obj
    o["ts"] = iso.string(from: Date())
    guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return }
    let url = actionsFileURL()
    if let h = try? FileHandle(forWritingTo: url) {
        h.seekToEndOfFile()
        h.write(data)
        h.write("\n".data(using: .utf8)!)
        try? h.close()
    } else {
        var d = data
        d.append("\n".data(using: .utf8)!)
        try? d.write(to: url, options: .atomic)
        // keep the file private to the user
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}

let center = UNUserNotificationCenter.current()

func registerCategories() {
    let snooze = UNNotificationAction(identifier: kSnooze, title: "Snooze 10 min", options: [])
    let dismiss = UNNotificationAction(identifier: kDismissButton, title: "Stop", options: [.destructive])
    let cat = UNNotificationCategory(identifier: kCategory, actions: [snooze, dismiss],
                                     intentIdentifiers: [], options: [.customDismissAction])
    center.setNotificationCategories([cat])
}

func makeRequest(_ item: Item, fireAt date: Date, identifier: String? = nil) -> UNNotificationRequest {
    let content = UNMutableNotificationContent()
    content.title = item.title
    content.body = item.body
    content.categoryIdentifier = kCategory
    content.threadIdentifier = "fyrway-reminders"
    if item.sound ?? true { content.sound = UNNotificationSound(named: UNNotificationSoundName("fyrway_reminder.wav")) }
    if item.mode == "alarm" {
        // Requires the time-sensitive entitlement to break through Focus; otherwise behaves as .active.
        content.interruptionLevel = .timeSensitive
    }
    var info: [String: Any] = ["osId": item.osId, "at": item.at, "mode": item.mode ?? "notification",
                               "title": item.title, "body": item.body, "sound": item.sound ?? true]
    if let v = item.reminderId { info["reminderId"] = v }
    if let v = item.key { info["key"] = v }
    if let v = item.deepLink { info["deepLink"] = v }
    content.userInfo = info

    let trigger: UNNotificationTrigger
    let interval = date.timeIntervalSinceNow
    if interval < 5 {
        trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, interval), repeats: false)
    } else {
        // Absolute instant: components carry an explicit time zone so a later
        // time-zone change does not shift the delivery instant.
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone.current
        var comps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        comps.timeZone = TimeZone.current
        trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
    }
    return UNNotificationRequest(identifier: identifier ?? "\(kPrefix)\(item.osId)", content: content, trigger: trigger)
}

func pendingRequests() -> [UNNotificationRequest] {
    var out: [UNNotificationRequest]? = nil
    center.getPendingNotificationRequests { out = $0 }
    wait { out != nil }
    return (out ?? []).filter { $0.identifier.hasPrefix(kPrefix) }
}

func deliveredNotifications() -> [UNNotification] {
    var out: [UNNotification]? = nil
    center.getDeliveredNotifications { out = $0 }
    wait { out != nil }
    return (out ?? []).filter { $0.request.identifier.hasPrefix(kPrefix) }
}

func settings() -> UNNotificationSettings? {
    var out: UNNotificationSettings? = nil
    center.getNotificationSettings { out = $0 }
    wait { out != nil }
    return out
}

func statusObject() -> [String: Any] {
    guard let s = settings() else { return ["ok": false, "error": "settings unavailable"] }
    return ["ok": true,
            "authorization": authStatusName(s.authorizationStatus),
            "alert": settingName(s.alertSetting),
            "sound": settingName(s.soundSetting),
            "timeSensitive": settingName(s.timeSensitiveSetting),
            "bundleId": Bundle.main.bundleIdentifier ?? ""]
}

func describe(_ r: UNNotificationRequest) -> [String: Any] {
    var o: [String: Any] = ["id": r.identifier, "title": r.content.title]
    for k in ["osId", "key", "reminderId", "deepLink", "mode"] { if let v = r.content.userInfo[k] { o[k] = v } }
    if let t = r.trigger as? UNCalendarNotificationTrigger, let d = t.nextTriggerDate() { o["at"] = iso.string(from: d) }
    if let t = r.trigger as? UNTimeIntervalNotificationTrigger, let d = t.nextTriggerDate() { o["at"] = iso.string(from: d) }
    return o
}

// MARK: - commands

func cmdAuthorize() -> Never {
    registerCategories()
    var done = false
    var granted = false
    var errText: String? = nil
    center.requestAuthorization(options: [.alert, .sound, .badge]) { g, e in
        granted = g
        errText = e?.localizedDescription
        done = true
    }
    // The first request shows a system prompt that needs a human click.
    wait(timeout: 120) { done }
    var o = statusObject()
    o["granted"] = granted
    if !done { o["error"] = "timed out waiting for the permission prompt" }
    if let e = errText { o["error"] = e }
    emit(o, code: done ? 0 : 1)
}

func cmdSchedule(_ path: String, replace: Bool) -> Never {
    guard let data = FileManager.default.contents(atPath: path) else { fail("cannot read \(path)") }
    let dec = JSONDecoder()
    let items: [Item]
    if let f = try? dec.decode(ItemFile.self, from: data) { items = f.items }
    else if let a = try? dec.decode([Item].self, from: data) { items = a }
    else { fail("invalid JSON (expected {\"items\":[...]})") }
    if items.count > 500 { fail("too many items (max 500)") }

    registerCategories()
    let now = Date()
    var scheduled: [String] = []
    var skipped: [[String: Any]] = []
    var wanted = Set<String>()
    var errors: [String] = []
    var remaining = 0
    let lock = NSLock()

    for item in items {
        guard item.osId > 0, item.osId < Int(Int32.max) else { skipped.append(["osId": item.osId, "reason": "bad id"]); continue }
        guard let date = parseDate(item.at) else { skipped.append(["osId": item.osId, "reason": "bad date"]); continue }
        let ident = "\(kPrefix)\(item.osId)"
        if date <= now { skipped.append(["osId": item.osId, "reason": "past"]); continue }
        wanted.insert(ident)
        let req = makeRequest(item, fireAt: date)
        lock.lock(); remaining += 1; lock.unlock()
        center.add(req) { err in
            lock.lock()
            if let err = err { errors.append("\(ident): \(err.localizedDescription)") } else { scheduled.append(ident) }
            remaining -= 1
            lock.unlock()
        }
    }
    wait { lock.lock(); defer { lock.unlock() }; return remaining == 0 }

    var removed: [String] = []
    if replace {
        // Keep helper-created snoozes (".snooze") unless their parent id was explicitly re-sent.
        let stale = pendingRequests().map { $0.identifier }.filter { id in
            !wanted.contains(id) && !id.hasSuffix(".snooze")
        }
        if !stale.isEmpty { center.removePendingNotificationRequests(withIdentifiers: stale) }
        removed = stale
    }
    let st = statusObject()
    emit(["ok": errors.isEmpty, "scheduled": scheduled.sorted(), "skipped": skipped, "removed": removed.sorted(),
          "errors": errors, "authorization": st["authorization"] ?? "unknown"], code: errors.isEmpty ? 0 : 1)
}

func cmdCancel(_ args: [String]) -> Never {
    let ids = args.flatMap { $0.split(separator: ",").map(String.init) }.compactMap { Int($0) }.filter { $0 > 0 }
    if ids.isEmpty { fail("usage: cancel <osId>[,<osId>...]", code: 2) }
    let idents = ids.flatMap { ["\(kPrefix)\($0)", "\(kPrefix)\($0).snooze"] }
    center.removePendingNotificationRequests(withIdentifiers: idents)
    center.removeDeliveredNotifications(withIdentifiers: idents)
    // removal is asynchronous inside usernoted; give it a moment before exiting
    RunLoop.main.run(until: Date().addingTimeInterval(0.3))
    emit(["ok": true, "cancelled": ids])
}

func cmdList() -> Never {
    emit(["ok": true, "pending": pendingRequests().map(describe)])
}

func cmdDelivered() -> Never {
    let out = deliveredNotifications().map { n -> [String: Any] in
        var o = describe(n.request)
        o["deliveredAt"] = iso.string(from: n.date)
        return o
    }
    emit(["ok": true, "delivered": out])
}

/// Cancels repeats due in the next 3 hours and clears the reminder's alerts from Notification Center.
func dropRepeats(of reminderId: String) {
    if reminderId.isEmpty { return }
    let until = Date().addingTimeInterval(3 * 3600)
    center.getPendingNotificationRequests { reqs in
        let ids = reqs.filter { r in
            guard r.identifier.hasPrefix(kPrefix), r.content.userInfo["reminderId"] as? String == reminderId,
                  let key = r.content.userInfo["key"] as? String, key.contains("~r"), !r.identifier.hasSuffix(".snooze"),
                  let t = r.trigger as? UNCalendarNotificationTrigger, let d = t.nextTriggerDate() else { return false }
            return d <= until
        }.map { $0.identifier }
        if !ids.isEmpty { center.removePendingNotificationRequests(withIdentifiers: ids) }
    }
    center.getDeliveredNotifications { shown in
        let ids = shown.filter { $0.request.identifier.hasPrefix(kPrefix) && $0.request.content.userInfo["reminderId"] as? String == reminderId }
            .map { $0.request.identifier }
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
}

// MARK: - notification response handling (no-argument launch)

final class Responder: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        // Nothing to do if launched without a pending response; quit shortly.
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { NSApp.terminate(nil) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let reminderId = info["reminderId"] as? String ?? ""
        let key = info["key"] as? String ?? ""
        let deepLink = info["deepLink"] as? String ?? "/today"
        let osId = info["osId"] as? Int ?? 0
        // Answered: the queued repeats ("<id>~r<n>@…") of what just rang must not ring.
        dropRepeats(of: reminderId)
        switch response.actionIdentifier {
        case kSnooze:
            let item = Item(osId: osId, title: response.notification.request.content.title,
                            body: response.notification.request.content.body,
                            at: iso.string(from: Date().addingTimeInterval(kSnoozeSeconds)),
                            sound: info["sound"] as? Bool, mode: info["mode"] as? String,
                            reminderId: reminderId, key: key, deepLink: deepLink)
            let req = makeRequest(item, fireAt: Date().addingTimeInterval(kSnoozeSeconds),
                                  identifier: "\(kPrefix)\(osId).snooze")
            center.add(req, withCompletionHandler: nil)
            recordAction(["action": "snooze", "reminderId": reminderId, "key": key, "osId": osId,
                          "until": item.at, "deepLink": deepLink])
        case kDismissButton, UNNotificationDismissActionIdentifier:
            recordAction(["action": "dismiss", "reminderId": reminderId, "key": key, "osId": osId])
        default:
            recordAction(["action": "open", "reminderId": reminderId, "key": key, "osId": osId, "deepLink": deepLink])
            var comps = URLComponents()
            comps.scheme = "fyrway"
            comps.host = "open"
            comps.queryItems = [URLQueryItem(name: "path", value: deepLink),
                                URLQueryItem(name: "reminderId", value: reminderId),
                                URLQueryItem(name: "key", value: key)]
            if let url = comps.url { NSWorkspace.shared.open(url) }
        }
        completionHandler()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { NSApp.terminate(nil) }
    }
}

// MARK: - entry

let args = Array(CommandLine.arguments.dropFirst()).filter { !$0.hasPrefix("-psn_") }

if args.isEmpty {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let responder = Responder()
    app.delegate = responder
    center.delegate = responder
    registerCategories()
    app.run()
    exit(0)
}

switch args[0] {
case "authorize": cmdAuthorize()
case "status": emit(statusObject())
case "schedule":
    guard args.count >= 2 else { fail("usage: schedule <json-file> [--replace]", code: 2) }
    cmdSchedule(args[1], replace: args.contains("--replace"))
case "cancel": cmdCancel(Array(args.dropFirst()))
case "list": cmdList()
case "delivered": cmdDelivered()
case "version": emit(["ok": true, "version": kVersion, "bundleId": Bundle.main.bundleIdentifier ?? ""])
default: fail("unknown command \(args[0]); expected authorize|status|schedule|cancel|list|delivered|version", code: 2)
}
