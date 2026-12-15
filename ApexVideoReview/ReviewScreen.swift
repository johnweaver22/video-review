import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum DeckPalette {
    static let background = Color(red: 0.025, green: 0.055, blue: 0.09)
    static let surface = Color(red: 0.065, green: 0.105, blue: 0.155)
    static let accent = Color(red: 0.91, green: 0.74, blue: 0.46)
    static let subdued = Color(red: 0.65, green: 0.73, blue: 0.81)
}

struct DeckButtonStyle: ButtonStyle {
    var selected = false
    var color = DeckPalette.accent
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(selected && color == DeckPalette.accent ? DeckPalette.background : .white)
            .padding(.horizontal, 12)
            .frame(minWidth: 44, minHeight: 44)
            .background(selected ? color : DeckPalette.surface, in: RoundedRectangle(cornerRadius: 10))
            .opacity(!isEnabled ? 0.42 : configuration.isPressed ? 0.72 : 1)
    }
}

struct ReviewScreen: View {
    @StateObject private var review = ReviewSession()
    @Environment(\.scenePhase) private var scenePhase
    @State private var photo: PhotosPickerItem?
    @State private var filesOpen = false
    @State private var cameraOpen = false
    @State private var importing = false
    @State private var originalWasRecorded = false
    @State private var drawing = false
    @State private var ink = InkColor.red
    @State private var width = InkWidth.medium
    @State private var strokes: [InkStroke] = []

    var body: some View {
        VStack(spacing: 12) {
            header
            if review.clip != nil {
                ViewThatFits {
                    HStack(spacing: 12) {
                        stage.frame(minWidth: 330)
                        drawingTools
                    }
                    VStack(spacing: 10) {
                        stage
                        ScrollView(.horizontal) { toolsRow }.scrollIndicators(.hidden)
                    }
                }
                transport
            } else {
                emptyStage
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
        .background(DeckPalette.background.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .foregroundStyle(.white)
        .tint(DeckPalette.accent)
        .fileImporter(isPresented: $filesOpen, allowedContentTypes: [.movie]) { result in
            switch result {
            case .success(let url): load {
                try await MediaFiles.importFromFiles(url)
            }
            case .failure(let error):
                if (error as NSError).code != NSUserCancelledError {
                    review.errorMessage = "The video couldn’t be imported from Files."
                }
            }
        }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            load {
                guard let movie = try await item.loadTransferable(type: ImportedMovie.self) else {
                    throw CocoaError(.fileReadUnknown)
                }
                return movie.url
            }
        }
        .fullScreenCover(isPresented: $cameraOpen) {
            CameraScreen { url in load(recorded: true) { url } }
        }
        .alert("Video review", isPresented: errorPresented) {
            Button("OK") { review.errorMessage = nil }
        } message: {
            Text(review.errorMessage ?? "")
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { review.pause() }
        }
    }

    private var errorPresented: Binding<Bool> {
        Binding(get: { review.errorMessage != nil }, set: { if !$0 { review.errorMessage = nil } })
    }

    private func load(recorded: Bool = false, _ transfer: @escaping () async throws -> URL) {
        importing = true
        review.pause()
        Task { @MainActor in
            defer {
                importing = false
                photo = nil
            }
            do {
                let url = try await transfer()
                await review.open(url)
                if review.clip == url {
                    originalWasRecorded = recorded
                    drawing = false
                    strokes.removeAll()
                }
            } catch {
                review.errorMessage = "The video couldn’t be imported. If it’s in iCloud, check that it’s downloaded."
            }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image("ApexWatermark")
                .resizable()
                .scaledToFit()
                .frame(width: 92, height: 46)
                .accessibilityLabel("Apex Swimming")
            Text("Video Review")
                .font(.system(size: 22, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.65)
            Spacer(minLength: 0)
            if importing { ProgressView().accessibilityLabel("Opening video") }
            if originalWasRecorded, let clip = review.clip {
                ShareLink(item: clip) {
                    Image(systemName: "square.and.arrow.up")
                }
                .buttonStyle(DeckButtonStyle())
                .accessibilityLabel("Share or save the original recording")
            }
            PhotosPicker(selection: $photo, matching: .videos, preferredItemEncoding: .current) {
                Image(systemName: "photo.on.rectangle")
            }
            .buttonStyle(DeckButtonStyle())
            .accessibilityLabel("Import from Photos")
            .disabled(importing)
            Button {
                filesOpen = true
            } label: {
                Image(systemName: "folder")
            }
            .buttonStyle(DeckButtonStyle())
            .accessibilityLabel("Import from Files")
            .disabled(importing)
            Button {
                review.pause()
                cameraOpen = true
            } label: {
                Label("Record", systemImage: "video")
                    .labelStyle(.iconOnly)
            }
            .buttonStyle(DeckButtonStyle(selected: true))
            .accessibilityLabel("Record video")
            .disabled(importing)
        }
    }

    private var emptyStage: some View {
        VStack(spacing: 16) {
            Image(systemName: "film").font(.system(size: 38, weight: .light)).foregroundStyle(DeckPalette.accent)
            Text("Import or record a clip")
                .font(.title2.bold())
            HStack(spacing: 8) {
                PhotosPicker(selection: $photo, matching: .videos, preferredItemEncoding: .current) {
                    Label("Photos", systemImage: "photo.on.rectangle")
                }
                Button { filesOpen = true } label: { Label("Files", systemImage: "folder") }
                Button { cameraOpen = true } label: { Label("Record", systemImage: "video") }
                    .buttonStyle(DeckButtonStyle(selected: true))
            }
            .buttonStyle(DeckButtonStyle())
            .disabled(importing)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(DeckPalette.surface, in: RoundedRectangle(cornerRadius: 14))
    }

    private var stage: some View {
        GeometryReader { geometry in
            let frame = geometry.size
            let videoWidth = min(frame.width, frame.height * CGFloat(review.aspectRatio))
            let videoHeight = videoWidth / CGFloat(review.aspectRatio)
            ZStack(alignment: .bottomTrailing) {
                PlayerSurface(player: review.player)
                    .accessibilityHidden(true)
                Image("ApexWatermark")
                    .resizable()
                    .scaledToFit()
                    .frame(width: min(130, max(40, videoWidth * 0.15)))
                    .shadow(color: .black, radius: 2)
                    .opacity(0.64)
                    .padding(10)
                    .accessibilityHidden(true)
                DrawingOverlay(strokes: $strokes, ink: ink, width: width, enabled: drawing)
            }
            .frame(width: videoWidth, height: videoHeight)
            .clipped()
            .position(x: frame.width / 2, y: frame.height / 2)
        }
        .frame(minHeight: 145, maxHeight: .infinity)
        .background(.black, in: RoundedRectangle(cornerRadius: 12))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var drawingTools: some View {
        VStack(spacing: 5) {
            drawToggle
            Divider().padding(.vertical, 2)
            ForEach(InkColor.allCases) { inkButton($0) }
            Divider().padding(.vertical, 2)
            ForEach(InkWidth.allCases) { widthButton($0) }
            Divider().padding(.vertical, 2)
            undoButton
            clearButton
        }
        .padding(5)
        .background(.black.opacity(0.2), in: RoundedRectangle(cornerRadius: 12))
    }

    private var toolsRow: some View {
        HStack(spacing: 5) {
            drawToggle
            ForEach(InkColor.allCases) { inkButton($0) }
            ForEach(InkWidth.allCases) { widthButton($0) }
            undoButton
            clearButton
        }
    }

    private func enableDrawing() {
        drawing = true
        review.pause()
    }

    private var drawToggle: some View {
        Button {
            if drawing { drawing = false } else { enableDrawing() }
        } label: {
            Image(systemName: drawing ? "pencil.circle.fill" : "pencil")
        }
        .buttonStyle(DeckButtonStyle(selected: drawing))
        .accessibilityLabel(drawing ? "Stop drawing" : "Draw")
    }

    private func inkButton(_ color: InkColor) -> some View {
        Button {
            ink = color
            enableDrawing()
        } label: {
            Circle()
                .fill(color.color)
                .overlay { Circle().strokeBorder(.white.opacity(0.6), lineWidth: 1) }
                .frame(width: 18, height: 18)
        }
        .buttonStyle(DeckButtonStyle(selected: ink == color))
        .accessibilityLabel(color.rawValue)
        .accessibilityAddTraits(ink == color ? .isSelected : [])
    }

    private func widthButton(_ size: InkWidth) -> some View {
        Button {
            width = size
            enableDrawing()
        } label: {
            Capsule()
                .fill(width == size ? DeckPalette.background : .white)
                .frame(width: 20, height: size.points)
        }
        .buttonStyle(DeckButtonStyle(selected: width == size))
        .accessibilityLabel("\(size.rawValue) line")
        .accessibilityAddTraits(width == size ? .isSelected : [])
    }

    private var undoButton: some View {
        Button { _ = strokes.popLast() } label: { Image(systemName: "arrow.uturn.backward") }
            .buttonStyle(DeckButtonStyle())
            .disabled(strokes.isEmpty)
            .accessibilityLabel("Undo drawing")
    }

    private var clearButton: some View {
        Button { strokes.removeAll() } label: { Image(systemName: "trash") }
            .buttonStyle(DeckButtonStyle())
            .disabled(strokes.isEmpty)
            .accessibilityLabel("Clear drawings")
    }

    private var transport: some View {
        VStack(spacing: 6) {
            HStack {
                Text(videoTime(review.position) + " / " + videoTime(review.duration))
                    .font(.system(.caption, design: .monospaced).monospacedDigit())
                Spacer()
                Text(review.clipInfo).font(.caption)
            }
            .foregroundStyle(DeckPalette.subdued)

            Scrubber(position: review.position, duration: review.duration, fine: false,
                     onDrag: review.drag(to:), onEnd: review.finishDrag(at:))
            Scrubber(position: review.position, duration: review.duration, fine: true,
                     onDrag: review.drag(to:), onEnd: review.finishDrag(at:))

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    playbackControls
                    Spacer(minLength: 4)
                    speedControls
                    Spacer(minLength: 4)
                    timerControls
                }
                VStack(spacing: 6) {
                    HStack {
                        playbackControls
                        Spacer()
                        timerControls
                    }
                    speedControls.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private var playbackControls: some View {
        HStack(spacing: 5) {
            Button { review.step(-1) } label: { Image(systemName: "backward.frame") }
                .accessibilityLabel("Previous frame")
            Button {
                drawing = false
                review.togglePlayback()
            } label: {
                Image(systemName: review.isPlaying ? "pause.fill" : "play.fill")
            }
            .accessibilityLabel(review.isPlaying ? "Pause" : "Play")
            Button { review.step(1) } label: { Image(systemName: "forward.frame") }
                .accessibilityLabel("Next frame")
        }
        .buttonStyle(DeckButtonStyle())
        .disabled(review.isSeeking)
    }

    private var speedControls: some View {
        HStack(spacing: 4) {
            ForEach(ReviewSession.speeds, id: \.self) { speed in
                Button("\(speed)%") { review.setSpeed(speed) }
                    .buttonStyle(DeckButtonStyle(selected: review.speed == speed))
                    .accessibilityLabel("\(speed) percent playback speed")
                    .accessibilityAddTraits(review.speed == speed ? .isSelected : [])
            }
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private var timerControls: some View {
        HStack(spacing: 5) {
            VStack(alignment: .leading, spacing: 1) {
                Text("STOPWATCH").font(.system(size: 9, weight: .semibold)).foregroundStyle(DeckPalette.subdued)
                Text(videoTime(review.elapsed))
                    .font(.system(size: 23, weight: .semibold, design: .monospaced))
                    .monospacedDigit()
                    .foregroundStyle(DeckPalette.accent)
            }
            .accessibilityElement(children: .combine)
            .padding(.trailing, 5)
            Button(review.timerRunning ? "Stop" : "Start") { review.toggleTimer() }
                .buttonStyle(DeckButtonStyle(selected: true))
                .disabled(review.isSeeking)
            Button {
                review.resetTimer()
            } label: {
                Image(systemName: "arrow.counterclockwise")
            }
            .buttonStyle(DeckButtonStyle())
            .accessibilityLabel("Reset stopwatch")
        }
        .fixedSize(horizontal: true, vertical: false)
    }
}

private struct Scrubber: View {
    let position: Double
    let duration: Double
    let fine: Bool
    let onDrag: (Double) -> Void
    let onEnd: (Double) -> Void
    @State private var origin: Double?

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let fraction = duration > 0 ? max(0, min(1, position / duration)) : 0
            ZStack {
                RoundedRectangle(cornerRadius: 9).fill(DeckPalette.surface)
                if fine {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.left.and.right")
                        Text("Fine scrub")
                    }
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(DeckPalette.subdued)
                } else {
                    ZStack(alignment: .leading) {
                        Capsule().fill(.white.opacity(0.18))
                        Capsule().fill(DeckPalette.accent).frame(width: (width - 24) * CGFloat(fraction))
                        Circle().fill(DeckPalette.accent).frame(width: 14, height: 14)
                            .offset(x: (width - 24) * CGFloat(fraction) - 7)
                    }
                    .frame(height: 4)
                    .padding(.horizontal, 12)
                }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: fine ? 1 : 0)
                .onChanged { drag in
                    if origin == nil { origin = position }
                    onDrag(target(drag, width: width))
                }
                .onEnded { drag in
                    onEnd(target(drag, width: width))
                    origin = nil
                })
        }
        .frame(height: 44)
        .accessibilityLabel(fine ? "Fine scrub" : "Video timeline")
        .accessibilityValue(videoTime(position))
        .accessibilityAdjustableAction { direction in
            let increment = fine ? 0.05 : 1.0
            switch direction {
            case .increment: onEnd(min(duration, position + increment))
            case .decrement: onEnd(max(0, position - increment))
            @unknown default: break
            }
        }
    }

    private func target(_ drag: DragGesture.Value, width: CGFloat) -> Double {
        if fine {
            return (origin ?? position) + Double(drag.translation.width) * 0.006
        }
        return Double((drag.location.x - 12) / max(1, width - 24)) * duration
    }
}

private struct PlayerSurface: UIViewRepresentable {
    let player: AVPlayer

    func makeUIView(context: Context) -> PlayerView {
        let view = PlayerView()
        view.playerLayer.videoGravity = .resizeAspect
        view.playerLayer.player = player
        return view
    }

    func updateUIView(_ view: PlayerView, context: Context) {}

    final class PlayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}
