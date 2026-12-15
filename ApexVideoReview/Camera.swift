import AVFoundation
import CoreMedia
import CoreVideo
import SwiftUI

enum CaptureMode: String, CaseIterable, Identifiable {
    case detail = "4K / 60 fps"
    case motion = "1080p / 120 fps"

    var id: Self { self }
    var width: Int32 { self == .detail ? 3840 : 1920 }
    var frameRate: Int32 { self == .detail ? 60 : 120 }

    func format(for device: AVCaptureDevice) -> AVCaptureDevice.Format? {
        let matching = device.formats.filter { format in
            let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
            return size.width == width && format.videoSupportedFrameRateRanges.contains {
                $0.minFrameRate <= Double(frameRate) && $0.maxFrameRate >= Double(frameRate)
            }
        }
        return matching.first(where: {
            CMFormatDescriptionGetMediaSubType($0.formatDescription) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        }) ?? matching.first
    }
}

final class PoolCamera: NSObject, ObservableObject, AVCaptureFileOutputRecordingDelegate, @unchecked Sendable {
    enum State: Equatable { case loading, ready, recording, saving, failed }
    @Published private(set) var state = State.loading
    @Published private(set) var mode: CaptureMode?
    @Published private(set) var modes: [CaptureMode] = []
    @Published private(set) var device: AVCaptureDevice?
    @Published var problem: String?
    @Published var recorded: URL?

    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "com.apexswimming.capture", qos: .userInitiated)
    private let output = AVCaptureMovieFileOutput()
    private var input: AVCaptureDeviceInput?
    private var stopped = false
    var rotationCoordinator: AVCaptureDevice.RotationCoordinator?

    @MainActor
    func start() async {
        let granted: Bool
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: granted = true
        case .notDetermined: granted = await AVCaptureDevice.requestAccess(for: .video)
        default: granted = false
        }
        guard !Task.isCancelled else { return }
        guard granted else {
            state = .failed
            problem = "Allow camera access in Settings to record a clip."
            return
        }
        queue.async {
            guard !self.stopped else { return }
            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: device) else {
                self.fail("A rear camera is unavailable.")
                return
            }
            let modes = CaptureMode.allCases.filter { $0.format(for: device) != nil }
            guard let initial = modes.first else {
                self.fail("The rear camera doesn’t expose either review recording mode.")
                return
            }

            self.session.beginConfiguration()
            guard self.session.canAddInput(input), self.session.canAddOutput(self.output) else {
                self.session.commitConfiguration()
                self.fail("The camera couldn’t be configured.")
                return
            }
            self.session.addInput(input)
            self.session.addOutput(self.output)
            self.input = input
            let configured = self.apply(initial, to: device)
            self.session.commitConfiguration()
            guard configured else {
                self.fail("This recording format couldn’t be set.")
                return
            }

            self.session.startRunning()
            guard self.session.isRunning else {
                self.fail("The camera couldn’t start.")
                return
            }
            DispatchQueue.main.async {
                self.device = device
                self.modes = modes
                self.mode = initial
                self.state = .ready
            }
        }
    }

    @MainActor
    func select(_ mode: CaptureMode) {
        guard state == .ready, self.mode != mode else { return }
        state = .loading
        queue.async {
            guard !self.stopped, let device = self.input?.device else { return }
            self.session.beginConfiguration()
            let configured = self.apply(mode, to: device)
            self.session.commitConfiguration()
            DispatchQueue.main.async {
                if configured {
                    self.mode = mode
                } else {
                    self.problem = "The camera couldn’t switch to this format."
                }
                self.state = .ready
            }
        }
    }

    private func apply(_ mode: CaptureMode, to device: AVCaptureDevice) -> Bool {
        guard let format = mode.format(for: device) else { return false }
        do {
            try device.lockForConfiguration()
            defer { device.unlockForConfiguration() }
            session.sessionPreset = .inputPriority
            device.activeFormat = format
            let interval = CMTime(value: 1, timescale: mode.frameRate)
            device.activeVideoMinFrameDuration = interval
            device.activeVideoMaxFrameDuration = interval
            return true
        } catch {
            return false
        }
    }

    @MainActor
    func toggleRecord() {
        if state == .recording {
            state = .saving
            queue.async {
                if self.output.isRecording { self.output.stopRecording() }
            }
            return
        }
        guard state == .ready else { return }
        let angle = rotationCoordinator?.videoRotationAngleForHorizonLevelCapture
        state = .loading
        queue.async {
            guard !self.stopped else { return }
            do {
                let url = try MediaFiles.newURL(named: "Apex-\(Int(Date().timeIntervalSince1970)).mov")
                guard let connection = self.output.connection(with: .video), connection.isActive else {
                    MediaFiles.remove(url)
                    self.fail("The camera connection was interrupted.")
                    return
                }
                if let angle, connection.isVideoRotationAngleSupported(angle) {
                    connection.videoRotationAngle = angle
                }
                self.output.startRecording(to: url, recordingDelegate: self)
            } catch {
                self.fail("A new video file couldn’t be created.")
            }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL: URL,
                    from connections: [AVCaptureConnection]) {
        queue.async {
            guard !self.stopped else {
                if output.isRecording { output.stopRecording() }
                return
            }
            DispatchQueue.main.async { self.state = .recording }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo outputFileURL: URL,
                    from connections: [AVCaptureConnection], error: Error?) {
        queue.async {
            let savedDespiteError = (error as NSError?)?.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool
            let succeeded = error == nil || savedDespiteError == true
            guard !self.stopped, succeeded else {
                MediaFiles.remove(outputFileURL)
                if !self.stopped { self.fail("Recording stopped before a usable video was saved.") }
                return
            }
            DispatchQueue.main.async {
                self.state = .saving
                self.recorded = outputFileURL
            }
        }
    }

    func close() {
        queue.async {
            self.stopped = true
            if self.output.isRecording { self.output.stopRecording() }
            if self.session.isRunning { self.session.stopRunning() }
        }
    }

    private func fail(_ message: String) {
        DispatchQueue.main.async {
            self.state = .failed
            self.problem = message
        }
    }
}

struct CameraScreen: View {
    @StateObject private var camera = PoolCamera()
    @Environment(\.dismiss) private var dismiss
    let onRecorded: (URL) -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Cancel") { dismiss() }
                    .disabled(camera.state == .recording || camera.state == .saving)
                Spacer()
                ForEach(camera.modes) { mode in
                    Button(mode.rawValue) { camera.select(mode) }
                        .buttonStyle(DeckButtonStyle(selected: camera.mode == mode))
                        .disabled(camera.state != .ready)
                }
            }
            .padding(16)

            if let device = camera.device {
                CameraPreview(camera: camera, device: device)
                    .ignoresSafeArea(edges: .horizontal)
            } else {
                ZStack {
                    Color.black
                    if camera.state == .loading { ProgressView() }
                }
            }

            if let problem = camera.problem {
                Text(problem).foregroundStyle(.white).padding(.top, 12)
            }

            HStack {
                switch camera.state {
                case .ready, .recording:
                    let recording = camera.state == .recording
                    Button {
                        camera.toggleRecord()
                    } label: {
                        Label(recording ? "Stop recording" : "Record video",
                              systemImage: recording ? "stop.circle.fill" : "record.circle")
                    }
                    .buttonStyle(DeckButtonStyle(selected: true, color: .red))
                case .saving:
                    ProgressView("Saving clip")
                case .loading:
                    if camera.device != nil { ProgressView() }
                case .failed:
                    Button("Return to review") { dismiss() }.buttonStyle(DeckButtonStyle())
                }
            }
            .frame(minHeight: 58)
            .padding(6)
        }
        .background(DeckPalette.background)
        .foregroundStyle(.white)
        .tint(DeckPalette.accent)
        .task { await camera.start() }
        .onDisappear { camera.close() }
        .onChange(of: camera.recorded) { _, url in
            guard let url else { return }
            dismiss()
            onRecorded(url)
        }
    }
}

private struct CameraPreview: UIViewRepresentable {
    let camera: PoolCamera
    let device: AVCaptureDevice

    func makeUIView(context: Context) -> Preview {
        let view = Preview()
        view.previewLayer.session = camera.session
        view.previewLayer.videoGravity = .resizeAspect
        let rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: view.previewLayer)
        camera.rotationCoordinator = rotation
        view.rotationObservation = rotation.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) {
            [weak view] coordinator, _ in
            let angle = coordinator.videoRotationAngleForHorizonLevelPreview
            DispatchQueue.main.async {
                guard let connection = view?.previewLayer.connection,
                      connection.isVideoRotationAngleSupported(angle) else { return }
                connection.videoRotationAngle = angle
            }
        }
        return view
    }

    func updateUIView(_ uiView: Preview, context: Context) {}

    final class Preview: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        var rotationObservation: NSKeyValueObservation?
    }
}
