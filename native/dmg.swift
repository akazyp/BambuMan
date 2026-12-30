import AppKit

// Finder places the app and the real Applications symlink over the two blank areas.
// electron-builder combines these 1x and 2x representations into the mounted TIFF.
// Reserve the bottom 100 pt for Finder's title, path and status bars.
let width = 720, height = 536
let output = URL(fileURLWithPath: "tmp/installer", isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)

func color(_ rgb: Int) -> NSColor {
    NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: 1)
}

func draw(scale: Int) throws {
    let image = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: width * scale, pixelsHigh: height * scale,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    image.size = NSSize(width: width, height: height)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let graphics = NSGraphicsContext(bitmapImageRep: image)!
    NSGraphicsContext.current = graphics
    // The logical size above already sets the backing scale, including on Retina.
    let h = CGFloat(height)
    func text(_ value: String, y: CGFloat, size: CGFloat, ink: Int,
              weight: NSFont.Weight = .regular, accent: String? = nil) {
        let style: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color(ink)
        ]
        let string = NSMutableAttributedString(string: value, attributes: style)
        if let accent, let range = value.range(of: accent) {
            string.addAttribute(.foregroundColor, value: color(0x64E7A7), range: NSRange(range, in: value))
        }
        let measured = string.size()
        precondition(measured.width <= CGFloat(width) - 64, "Installer line exceeds available width: \(value)")
        let left = (CGFloat(width) - measured.width) / 2
        string.draw(at: NSPoint(x: left.rounded(), y: (h - y - measured.height / 2).rounded()))
    }
    func panel(_ top: CGFloat, _ size: CGFloat, _ fill: Int) {
        color(fill).setFill()
        NSRect(x: 0, y: h - top - size, width: CGFloat(width), height: size).fill()
    }
    panel(0, h, 0x121619)
    panel(0, 296, 0xEFF4F2)
    text("安装 BambuMan", y: 48, size: 27, ink: 0x14241F, weight: .semibold)
    text("把图标拖到右侧文件夹，再从「应用程序」打开。", y: 88, size: 17, ink: 0x354842)

    color(0x04844B).setStroke()
    let arrow = NSBezierPath()
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    arrow.lineWidth = 6
    arrow.move(to: NSPoint(x: 306, y: h - 168))
    arrow.line(to: NSPoint(x: 414, y: h - 168))
    arrow.move(to: NSPoint(x: 394, y: h - 148))
    arrow.line(to: NSPoint(x: 414, y: h - 168))
    arrow.line(to: NSPoint(x: 394, y: h - 188))
    arrow.stroke()

    text("如果提示无法验证开发者，请先确认来源可信。", y: 351, size: 16, ink: 0xC3CCD0)
    text("在「系统设置 → 隐私与安全性」里，点 BambuMan 旁的「仍要打开」。",
         y: 386, size: 17, ink: 0xF5F7F8, weight: .medium, accent: "「仍要打开」")
    // Sample the arrow in backing pixels so a double-applied Retina scale fails the build.
    let pixel = image.colorAt(x: 360 * scale, y: 168 * scale)?.usingColorSpace(.sRGB)
    guard let pixel, pixel.greenComponent > pixel.redComponent + 0.3 else {
        throw NSError(domain: "BambuMan.Installer", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "Installer arrow misaligned at \(scale)x"])
    }
    let name = scale == 1 ? "window.png" : "window@2x.png"
    try image.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(name))
}

try draw(scale: 1)
try draw(scale: 2)
