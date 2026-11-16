// Renders a solid brand-color splash with a centered logo.
// usage: swift make-splash.swift <out.png> <width> <height> <#RRGGBB> <logo.png> <logoWidthFractionOfShortSide>
import AppKit

let a = CommandLine.arguments
guard a.count == 7, let w = Int(a[2]), let h = Int(a[3]), let frac = Double(a[6]) else {
    FileHandle.standardError.write("usage: make-splash <out> <w> <h> <#hex> <logo> <fraction>\n".data(using: .utf8)!); exit(2)
}
let hex = a[4].replacingOccurrences(of: "#", with: "")
let v = UInt32(hex, radix: 16)!
let bg = CGColor(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
guard let logoImg = NSImage(contentsOfFile: a[5]), let logo = logoImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(1) }
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.setFillColor(bg)
ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
let lw = Double(min(w, h)) * frac
let lh = lw * Double(logo.height) / Double(logo.width)
ctx.interpolationQuality = .high
ctx.draw(logo, in: CGRect(x: (Double(w) - lw) / 2, y: (Double(h) - lh) / 2, width: lw, height: lh))
let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[1]))
