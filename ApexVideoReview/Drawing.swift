import SwiftUI

enum InkColor: String, CaseIterable, Identifiable {
    case red = "Red"
    case darkBlue = "Dark blue"
    case yellow = "Yellow"

    var id: Self { self }
    var color: Color {
        switch self {
        case .red: Color(red: 1, green: 0.19, blue: 0.25)
        case .darkBlue: Color(red: 0.04, green: 0.18, blue: 0.43)
        case .yellow: Color(red: 1, green: 0.85, blue: 0.12)
        }
    }
}

enum InkWidth: String, CaseIterable, Identifiable {
    case thin = "Thin"
    case medium = "Medium"
    case thick = "Thick"

    var id: Self { self }
    var points: CGFloat {
        switch self {
        case .thin: 2
        case .medium: 4
        case .thick: 7
        }
    }
}

struct InkStroke {
    let ink: InkColor
    let width: InkWidth
    var points: [CGPoint]
}

struct DrawingOverlay: View {
    @Binding var strokes: [InkStroke]
    let ink: InkColor
    let width: InkWidth
    let enabled: Bool
    @State private var pendingStroke: InkStroke?

    var body: some View {
        GeometryReader { geometry in
            Canvas { context, size in
                for stroke in strokes { render(stroke, context: context, size: size) }
                if let pendingStroke { render(pendingStroke, context: context, size: size) }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { drag in
                    let point = normalized(drag.location, in: geometry.size)
                    if pendingStroke == nil {
                        pendingStroke = InkStroke(ink: ink, width: width, points: [point])
                    } else {
                        pendingStroke?.points.append(point)
                    }
                }
                .onEnded { _ in
                    if let pendingStroke { strokes.append(pendingStroke) }
                    pendingStroke = nil
                }
            )
        }
        .allowsHitTesting(enabled)
        .accessibilityHidden(true)
        .onChange(of: enabled) { _, isEnabled in
            if !isEnabled { pendingStroke = nil }
        }
        .clipped()
    }

    private func normalized(_ point: CGPoint, in size: CGSize) -> CGPoint {
        CGPoint(x: min(1, max(0, point.x / max(1, size.width))),
                y: min(1, max(0, point.y / max(1, size.height))))
    }

    private func render(_ stroke: InkStroke, context: GraphicsContext, size: CGSize) {
        let points = stroke.points.map { CGPoint(x: $0.x * size.width, y: $0.y * size.height) }
        guard let first = points.first else { return }
        let width = stroke.width.points
        if points.count == 1 {
            let circle = CGRect(x: first.x - width / 2, y: first.y - width / 2, width: width, height: width)
            context.fill(Path(ellipseIn: circle), with: .color(stroke.ink.color))
            return
        }
        var line = Path()
        line.addLines(points)
        context.stroke(line, with: .color(stroke.ink.color),
                       style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }
}
