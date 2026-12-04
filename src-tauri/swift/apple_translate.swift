// Apple's on-device translation (the Translation framework) for Log lines: offline once the
// language pair is downloaded in System Settings → General → Language & Region → Translation
// Languages. Compiled by build.rs into a static library; src/reader/apple_translate.rs is its only
// caller. The framework is Swift-only, so this is the C-callable face it gets.
//
// A session can be created outside SwiftUI only from macOS 26 (`init(installedSource:target:)`);
// earlier systems answer `unavailable`. The framework is weak-linked (build.rs), so the app still
// launches on macOS 14, which has none.

import Foundation
import Translation

/// The answer handed back to Rust: a status code and a UTF-8 string, both valid only during the call.
public typealias KimochiTranslateDone = @convention(c) (UnsafeMutableRawPointer?, Int32, UnsafePointer<CChar>?) -> Void

/// Status codes shared with apple_translate.rs.
private enum Code: Int32 {
  case ok = 0
  case failed = 1
  case unavailable = 2
  case notInstalled = 3
  case unsupported = 4
}

/// One session per language pair, kept: creating one loads the on-device model.
@available(macOS 26.0, *)
private actor Sessions {
  static let shared = Sessions()
  private var sessions: [String: TranslationSession] = [:]

  func session(_ source: Locale.Language, _ target: Locale.Language) -> TranslationSession {
    let key = "\(source.maximalIdentifier)>\(target.maximalIdentifier)"
    if let session = sessions[key] { return session }
    let session = TranslationSession(installedSource: source, target: target)
    sessions[key] = session
    return session
  }

  func drop(_ source: Locale.Language, _ target: Locale.Language) {
    sessions["\(source.maximalIdentifier)>\(target.maximalIdentifier)"] = nil
  }
}

private func finish(_ done: KimochiTranslateDone, _ context: UnsafeMutableRawPointer?, _ code: Code, _ text: String) {
  text.withCString { done(context, code.rawValue, $0) }
}

/// Whether `source` → `target` can be translated here: "installed", "supported" (downloadable),
/// "unsupported", or "unavailable" (macOS before 26).
@_cdecl("kimochi_apple_translation_status")
public func kimochiAppleTranslationStatus(
  _ source: UnsafePointer<CChar>,
  _ target: UnsafePointer<CChar>,
  _ context: UnsafeMutableRawPointer?,
  _ done: KimochiTranslateDone
) {
  let source = Locale.Language(identifier: String(cString: source))
  let target = Locale.Language(identifier: String(cString: target))
  let box = UnsafeSendable(context)
  guard #available(macOS 26.0, *) else {
    finish(done, context, .ok, "unavailable")
    return
  }
  Task.detached {
    let status = await LanguageAvailability().status(from: source, to: target)
    let name: String
    switch status {
    case .installed: name = "installed"
    case .supported: name = "supported"
    case .unsupported: name = "unsupported"
    @unknown default: name = "unsupported"
    }
    finish(done, box.value, .ok, name)
  }
}

/// Translate `text` from `source` to `target`. Calls `done` exactly once, from another thread.
@_cdecl("kimochi_apple_translate")
public func kimochiAppleTranslate(
  _ text: UnsafePointer<CChar>,
  _ source: UnsafePointer<CChar>,
  _ target: UnsafePointer<CChar>,
  _ context: UnsafeMutableRawPointer?,
  _ done: KimochiTranslateDone
) {
  let text = String(cString: text)
  let source = Locale.Language(identifier: String(cString: source))
  let target = Locale.Language(identifier: String(cString: target))
  let box = UnsafeSendable(context)
  guard #available(macOS 26.0, *) else {
    finish(done, context, .unavailable, "Translating on this Mac needs macOS 26 or later")
    return
  }
  Task.detached {
    switch await LanguageAvailability().status(from: source, to: target) {
    case .installed: break
    case .supported:
      finish(done, box.value, .notInstalled, "The translation language isn't downloaded")
      return
    default:
      finish(done, box.value, .unsupported, "This Mac can't translate from this language")
      return
    }
    do {
      let session = await Sessions.shared.session(source, target)
      let response = try await session.translate(text)
      finish(done, box.value, .ok, response.targetText)
    } catch {
      // A session can go stale (a language removed and downloaded again): start afresh next time.
      await Sessions.shared.drop(source, target)
      finish(done, box.value, .failed, error.localizedDescription)
    }
  }
}

/// Rust's context pointer, carried into the task untouched.
private struct UnsafeSendable: @unchecked Sendable {
  let value: UnsafeMutableRawPointer?
  init(_ value: UnsafeMutableRawPointer?) { self.value = value }
}
