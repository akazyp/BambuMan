import Foundation
import Vision

struct OcrLineOutput: Codable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct OcrOutput: Codable {
    let lines: [OcrLineOutput]
    let fullText: String
}

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: bambu-ocr <image-path>\n", stderr)
    exit(2)
}

let imagePath = CommandLine.arguments[1]
let imageURL = URL(fileURLWithPath: imagePath)

guard FileManager.default.fileExists(atPath: imagePath) else {
    fputs("Image file not found: \(imagePath)\n", stderr)
    exit(3)
}

var recognizedLines: [OcrLineOutput] = []
var requestError: Error?

let request = VNRecognizeTextRequest { req, err in
    if let err = err {
        requestError = err
        return
    }
    guard let observations = req.results as? [VNRecognizedTextObservation] else {
        return
    }
    // Sort top-to-bottom (Vision y-origin is bottom-left)
    let sorted = observations.sorted { a, b in
        if abs(a.boundingBox.origin.y - b.boundingBox.origin.y) > 0.015 {
            return a.boundingBox.origin.y > b.boundingBox.origin.y
        }
        return a.boundingBox.origin.x < b.boundingBox.origin.x
    }
    for obs in sorted {
        if let candidate = obs.topCandidates(1).first {
            let trimmed = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                let b = obs.boundingBox
                recognizedLines.append(OcrLineOutput(
                    text: trimmed, confidence: candidate.confidence,
                    x: Double(b.minX), y: Double(1 - b.maxY), w: Double(b.width), h: Double(b.height)))
            }
        }
    }
}

request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["zh-Hans", "en-US"]
// 品牌、材质和部分色名不是词典里的词，不提示的话会被“纠正”成别的
request.customWords = [
    "Bambu", "SUNLU", "eSUN", "JAYO", "R3D", "Creality", "CaiLab", "TINMORRY", "Polymaker", "ELEGOO", "Anycubic",
    "Kexcelled", "Overture", "Flashforge", "LANBO", "QEZHU", "PLA", "PLA+", "PETG", "ABS", "ASA", "TPU", "Matte", "Silk",
    "Marble", "Refill", "RoHS", "GTS", "三绿", "易生", "创想三维", "彩多屋", "大简", "兰博", "天瑞", "七竹", "哑光", "大理石", "丝绸", "净重", "线径", "克莱因蓝",
]

let handler = VNImageRequestHandler(url: imageURL, options: [:])

do {
    try handler.perform([request])
    if let err = requestError {
        fputs("Vision OCR failed: \(err.localizedDescription)\n", stderr)
        exit(4)
    }
    let fullText = recognizedLines.map { $0.text }.joined(separator: "\n")
    let output = OcrOutput(lines: recognizedLines, fullText: fullText)
    let encoder = JSONEncoder()
    let data = try encoder.encode(output)
    FileHandle.standardOutput.write(data)
} catch {
    fputs("Vision handler error: \(error.localizedDescription)\n", stderr)
    exit(5)
}
