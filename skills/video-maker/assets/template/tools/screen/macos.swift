// Records the screen or one window with the system sound (ScreenCaptureKit, macOS 15+). Compiled by tools/record_screen.ts.
//   recorder --list
//   recorder OUTPUT.mov SECONDS FPS SOUND(0|1) WINDOW(part of the app name or title, or "") [apps to leave out…]
import AVFoundation
import Foundation
import ScreenCaptureKit

final class Delegate: NSObject, SCRecordingOutputDelegate, SCStreamDelegate {
  let finished = DispatchSemaphore(value: 0)
  func recordingOutputDidStartRecording(_ output: SCRecordingOutput) { print("started"); fflush(stdout) }
  func recordingOutputDidFinishRecording(_ output: SCRecordingOutput) { finished.signal() }
  func recordingOutput(_ output: SCRecordingOutput, didFailWithError error: Error) { stop(error) }
  func stream(_ stream: SCStream, didStopWithError error: Error) { stop(error) }
  private func stop(_ error: Error) {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    // the window may have been closed: what was recorded until now still has to be written
    DispatchQueue.global().async { [finished] in
      _ = finished.wait(timeout: .now() + 10)
      exit(1)
    }
  }
}

func abort(_ message: String) -> Never {
  FileHandle.standardError.write(Data("\(message)\n".utf8))
  exit(2)
}

_ = CGMainDisplayID() // connects to the window server; without it, a window filter crashes a command line program
let arguments = Array(CommandLine.arguments.dropFirst())
let content: SCShareableContent
do {
  content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
} catch {
  abort("no permission to record the screen: System Settings > Privacy & Security > Screen & System Audio Recording, allow the app that runs this command, then restart that app")
}

func name(_ window: SCWindow) -> String { "\(window.owningApplication?.applicationName ?? "") — \(window.title ?? "")" }
let windows = content.windows.filter { $0.windowLayer == 0 && $0.frame.width > 100 && $0.frame.height > 100 }

if arguments == ["--list"] {
  windows.forEach { print(name($0)) }
  exit(0)
}
guard arguments.count >= 5, let seconds = Double(arguments[1]), let fps = Int32(arguments[2]) else { abort("wrong arguments") }

let filter: SCContentFilter
if arguments[4].isEmpty {
  guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) else { abort("no screen found") }
  let excluded = content.applications.filter { app in
    arguments.dropFirst(5).contains { app.bundleIdentifier.localizedCaseInsensitiveContains($0) || app.applicationName.localizedCaseInsensitiveContains($0) }
  }
  filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
} else {
  let found = windows.filter { name($0).localizedCaseInsensitiveContains(arguments[4]) }
  guard let window = found.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else { abort("no open window matches \"\(arguments[4])\"") }
  filter = SCContentFilter(desktopIndependentWindow: window)
}

let configuration = SCStreamConfiguration()
configuration.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale)) / 2 * 2
configuration.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale)) / 2 * 2
configuration.minimumFrameInterval = CMTime(value: 1, timescale: fps)
configuration.capturesAudio = arguments[3] == "1"
configuration.sampleRate = 48000
configuration.channelCount = 2
configuration.showsCursor = true

let delegate = Delegate()
let stream = SCStream(filter: filter, configuration: configuration, delegate: delegate)
let output = SCRecordingOutputConfiguration()
output.outputURL = URL(fileURLWithPath: arguments[0])
output.outputFileType = .mov
output.videoCodecType = .hevc

// SIGINT and SIGTERM close the file properly.
nonisolated(unsafe) var stopping = false
let signals = [SIGINT, SIGTERM].map { number in
  signal(number, SIG_IGN)
  let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
  source.setEventHandler { stopping = true }
  source.resume()
  return source
}

do {
  try stream.addRecordingOutput(SCRecordingOutput(configuration: output, delegate: delegate))
  try await stream.startCapture()
  let end = Date().addingTimeInterval(seconds)
  while !stopping && Date() < end { try await Task.sleep(for: .milliseconds(100)) }
  try await stream.stopCapture()
} catch {
  abort(error.localizedDescription)
}
_ = signals.count
_ = delegate.finished.wait(timeout: .now() + 15)
