import AVFoundation
import Combine
import CoreMedia
import Foundation

struct FrameIndex {
    let times: [Double]

    func frame(atOrBefore time: Double) -> Double {
        let index = lowerBound(time + 0.00001) - 1
        return times.indices.contains(index) ? times[index] : times.first ?? time
    }

    func stepped(from time: Double, direction: Int) -> Double? {
        let index = direction > 0 ? lowerBound(time + 0.00001) : lowerBound(time - 0.00001) - 1
        return times.indices.contains(index) ? times[index] : nil
    }

    private func lowerBound(_ target: Double) -> Int {
        var lower = 0
        var upper = times.count
        while lower < upper {
            let middle = (lower + upper) / 2
            if times[middle] < target {
                lower = middle + 1
            } else {
                upper = middle
            }
        }
        return lower
    }

    static func read(asset: AVURLAsset, track: AVAssetTrack) -> FrameIndex? {
        guard let reader = try? AVAssetReader(asset: asset) else { return nil }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else { return nil }
        reader.add(output)
        guard reader.startReading() else { return nil }

        var times: [Double] = []
        while !Task.isCancelled, let sample = output.copyNextSampleBuffer() {
            let time = CMSampleBufferGetPresentationTimeStamp(sample).seconds
            if time.isFinite && time >= 0 { times.append(time) }
        }
        if Task.isCancelled { reader.cancelReading() }
        guard reader.status == .completed, !times.isEmpty else { return nil }
        return FrameIndex(times: times.sorted())
    }
}

@MainActor
final class ReviewSession: ObservableObject {
    let player = AVPlayer()
    static let speeds = [100, 50, 40, 30, 20, 10]

    @Published private(set) var clip: URL?
    @Published private(set) var clipInfo = ""
    @Published private(set) var aspectRatio = 16.0 / 9.0
    @Published private(set) var duration = 0.0
    @Published private(set) var position = 0.0
    @Published private(set) var speed = 100
    @Published private(set) var isPlaying = false
    @Published private(set) var timerRunning = false
    @Published private(set) var elapsed = 0.0
    @Published private(set) var isSeeking = false
    @Published var errorMessage: String?

    private var timeObserver: Any?
    private var statusObservation: NSKeyValueObservation?
    private var endObservation: NSObjectProtocol?
    private var frameTask: Task<FrameIndex?, Never>?
    private var frames: FrameIndex?
    private var timerAnchor = 0.0
    private var timerBase = 0.0
    private var scrubTarget: Double?
    private var queuedSeek: Double?
    private var seekInFlight = false
    private var seekGeneration = 0

    init() {
        player.automaticallyWaitsToMinimizeStalling = false
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 120), queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.updatePosition() }
        }
    }

    deinit {
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        if let endObservation { NotificationCenter.default.removeObserver(endObservation) }
        frameTask?.cancel()
    }

    func open(_ url: URL) async {
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        do {
            let duration = try await asset.load(.duration).seconds
            guard try await asset.load(.isPlayable), duration.isFinite, duration > 0,
                  let track = try await asset.loadTracks(withMediaType: .video).first else {
                throw CocoaError(.fileReadUnsupportedScheme)
            }
            let size = try? await track.load(.naturalSize)
            let fps = try? await track.load(.nominalFrameRate)
            let transform = try? await track.load(.preferredTransform)
            if let size {
                let display = CGRect(origin: .zero, size: size).applying(transform ?? .identity)
                aspectRatio = display.width > 0 && display.height > 0 ? Double(display.width / display.height) : 16.0 / 9.0
            } else {
                aspectRatio = 16.0 / 9.0
            }
            let previous = clip
            pause()
            frameTask?.cancel()
            frames = nil
            seekGeneration += 1
            player.currentItem?.cancelPendingSeeks()
            seekInFlight = false
            queuedSeek = nil
            scrubTarget = nil
            isSeeking = false
            position = 0
            speed = 100
            resetTimer()
            self.duration = duration
            var metadata: [String] = []
            if let size { metadata.append("\(Int(abs(size.width))) × \(Int(abs(size.height)))") }
            if let fps, fps.isFinite, fps > 0 { metadata.append("\(Int(fps.rounded())) fps") }
            clipInfo = metadata.joined(separator: " · ")
            let item = AVPlayerItem(asset: asset)
            player.replaceCurrentItem(with: item)
            clip = url
            observe(item)
            if let previous { MediaFiles.remove(previous) }

            let task = Task.detached(priority: .utility) { FrameIndex.read(asset: asset, track: track) }
            frameTask = task
            Task { [weak self] in
                let index = await task.value
                guard self?.clip == url else { return }
                self?.frames = index
            }
        } catch {
            MediaFiles.remove(url)
            errorMessage = "This video couldn’t be opened. Try a compatible MOV or MP4 clip."
        }
    }

    private func observe(_ item: AVPlayerItem) {
        statusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self, weak item] _, _ in
            Task { @MainActor in
                guard let self, let item, self.player.currentItem === item, item.status == .failed else { return }
                self.pause()
                self.errorMessage = "The iPad couldn’t play this video. Try another format."
            }
        }
        if let endObservation { NotificationCenter.default.removeObserver(endObservation) }
        endObservation = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
        ) { [weak self, weak item] _ in
            Task { @MainActor in
                guard let self, let item, self.player.currentItem === item else { return }
                self.pause()
                if self.timerRunning { self.toggleTimer() }
            }
        }
    }

    func togglePlayback() {
        guard clip != nil, !isSeeking else { return }
        if isPlaying {
            pause()
        } else if position >= duration - 0.001 {
            seek(to: 0, resume: true)
        } else {
            play()
        }
    }

    private func play() {
        isPlaying = true
        player.playImmediately(atRate: Float(speed) / 100)
    }

    func pause() {
        player.pause()
        isPlaying = false
        updatePosition()
    }

    func setSpeed(_ value: Int) {
        speed = value
        if isPlaying { play() }
    }

    func toggleTimer() {
        guard clip != nil, !isSeeking else { return }
        let time = mediaTime
        let mark = isPlaying ? time : (frames?.frame(atOrBefore: time) ?? time)
        if timerRunning {
            elapsed = measured(at: mark)
            timerBase = elapsed
            timerRunning = false
        } else {
            timerAnchor = mark
            timerRunning = true
        }
    }

    func resetTimer() {
        timerRunning = false
        timerBase = 0
        timerAnchor = 0
        elapsed = 0
    }

    private func measured(at time: Double) -> Double {
        timerBase + max(0, time - timerAnchor)
    }

    private var mediaTime: Double {
        let time = player.currentTime().seconds
        return time.isFinite ? min(duration, max(0, time)) : position
    }

    private func updatePosition() {
        guard scrubTarget == nil, !isSeeking else { return }
        position = mediaTime
        if timerRunning { elapsed = measured(at: position) }
    }

    func drag(to seconds: Double) {
        let target = min(duration, max(0, seconds))
        if isSeeking {
            seekGeneration += 1
            player.currentItem?.cancelPendingSeeks()
            isSeeking = false
        }
        if scrubTarget == nil { pause() }
        scrubTarget = target
        position = target
        if timerRunning { elapsed = measured(at: target) }
        queuedSeek = target
        seekPreview()
    }

    private func seekPreview() {
        guard !seekInFlight, let target = queuedSeek else { return }
        seekInFlight = true
        queuedSeek = nil
        let generation = seekGeneration
        let tolerance = CMTime(value: 1, timescale: 40)
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600_000),
                    toleranceBefore: tolerance, toleranceAfter: tolerance) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.seekGeneration == generation else { return }
                self.seekInFlight = false
                self.seekPreview()
            }
        }
    }

    func finishDrag(at seconds: Double) {
        pause()
        let target = min(duration, max(0, seconds))
        seek(to: frames?.frame(atOrBefore: target) ?? target)
    }

    func step(_ direction: Int) {
        guard let item = player.currentItem, !isSeeking else { return }
        pause()
        if let frames {
            if let next = frames.stepped(from: mediaTime, direction: direction) {
                seek(to: next)
            }
        } else if (direction < 0 ? item.canStepBackward : item.canStepForward) {
            item.step(byCount: direction)
            updatePosition()
        }
    }

    private func seek(to seconds: Double, resume: Bool = false) {
        queuedSeek = nil
        seekInFlight = false
        seekGeneration += 1
        let generation = seekGeneration
        let target = min(duration, max(0, seconds))
        scrubTarget = target
        isSeeking = true
        position = target
        if timerRunning { elapsed = measured(at: target) }
        player.currentItem?.cancelPendingSeeks()
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600_000),
                    toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            Task { @MainActor in
                guard let self, self.seekGeneration == generation else { return }
                self.isSeeking = false
                self.scrubTarget = nil
                self.updatePosition()
                if finished && resume { self.play() }
            }
        }
    }
}

func videoTime(_ seconds: Double) -> String {
    let hundredths = Int((max(0, seconds) * 100).rounded())
    return String(format: "%02d:%02d.%02d", hundredths / 6000, hundredths / 100 % 60, hundredths % 100)
}
